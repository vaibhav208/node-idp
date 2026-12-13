// The only way the UI talks to the API. Every response is checked against the
// schemas in @idp/contracts, so a contract change shows up as a type error
// here and a mismatch at runtime becomes a clear ApiError, never bad data.
import {
  appLogsResponse,
  appStatusResponse,
  rollbackResponse,
  pipelineRunsResponse,
  runtimeConfigResponse,
  appConfigResponse,
  appListResponse,
  applyRunResponse,
  serverSummary,
  environmentResponse,
  moduleListResponse,
  previewResponse,
  serverListResponse,
  createAppResponse,
  errorResponse,
  healthResponse,
  meResponse,
  readinessResponse,
  user as userSchema,
  userListResponse,
} from '@idp/contracts';
import type {
  AppLogsResponse,
  AppStatusResponse,
  RollbackResponse,
  PipelineRunsResponse,
  PutRuntimeConfigRequest,
  RuntimeConfigResponse,
  AppConfigResponse,
  AppSummary,
  PutAppConfigRequest,
  ApplyRun,
  CreateAppResponse,
  EnvironmentResponse,
  ModuleInfo,
  PreviewResponse,
  ServerSummary,
  HealthResponse,
  ReadinessResponse,
  Role,
  User,
  UserListResponse,
} from '@idp/contracts';

/** The dev server (and later Nginx) forwards /api/* to the API. */
export const API_BASE = '/api';

/** Codes from the API's error contract, plus client-side ones. */
export type ApiErrorCode = string;

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly requestId: string | undefined;

  constructor(code: ApiErrorCode, message: string, status: number, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.requestId = requestId;
  }
}

interface Parser<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false };
}

interface RequestOptions<T> {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly body?: unknown;
  /** A file or bytes sent as is, with its own content type (instead of JSON). */
  readonly raw?: { readonly data: Blob; readonly contentType: string };
  /** Parses the body of an OK answer; omit for answers without a body (204). */
  readonly parser?: Parser<T>;
  readonly okStatuses?: readonly number[];
  readonly signal?: AbortSignal | undefined;
}

/** One API call. Same-origin, so the browser sends the session cookie (and Origin) itself. */
async function request<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
  const { method = 'GET', body: payload, raw, parser, okStatuses = [200], signal } = options;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        ...(raw ? { 'content-type': raw.contentType } : {}),
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(raw
        ? { body: raw.data }
        : payload === undefined
          ? {}
          : { body: JSON.stringify(payload) }),
      signal: signal ?? null,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('NETWORK', 'The API is unreachable.', 0);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  if (okStatuses.includes(response.status)) {
    if (!parser) return undefined as T;
    const parsed = parser.safeParse(body);
    if (parsed.success) return parsed.data;
    throw new ApiError('INVALID_RESPONSE', `Unexpected response from ${path}.`, response.status);
  }

  const failure = errorResponse.safeParse(body);
  if (failure.success) {
    const { code, message, requestId } = failure.data.error;
    throw new ApiError(code, message, response.status, requestId);
  }
  throw new ApiError('HTTP_ERROR', `${path} answered ${String(response.status)}.`, response.status);
}

/** GET /healthz: is the API process up? */
export function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return request('/healthz', { parser: healthResponse, signal });
}

/** GET /readyz: can the API serve traffic? 503 still carries a valid body. */
export function getReadiness(signal?: AbortSignal): Promise<ReadinessResponse> {
  return request('/readyz', { parser: readinessResponse, okStatuses: [200, 503], signal });
}

/** Where the browser goes to sign in (a full page navigation, not fetch). */
export const LOGIN_URL = `${API_BASE}/auth/github/login`;

/** GET /auth/me: the signed-in user, or null when not signed in (401). */
export async function getMe(signal?: AbortSignal): Promise<User | null> {
  try {
    return (await request('/auth/me', { parser: meResponse, signal })).user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

/** POST /auth/logout. */
export function logout(): Promise<void> {
  return request('/auth/logout', { method: 'POST', okStatuses: [204] });
}

/** GET /users (admin). */
export function listUsers(signal?: AbortSignal): Promise<UserListResponse['users']> {
  return request('/users', { parser: userListResponse, signal }).then((r) => r.users);
}

/** PATCH /users/:id (admin): change another user's role. */
export function updateUserRole(id: string, role: Role): Promise<User> {
  return request(`/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: { role },
    parser: userSchema,
  });
}

/** GET /apps. */
export function listApps(signal?: AbortSignal): Promise<AppSummary[]> {
  return request('/apps', { parser: appListResponse, signal }).then((r) => r.apps);
}

/** POST /apps?name=: the app's ZIP becomes a new GitHub repo. */
export function createApp(name: string, zip: File): Promise<CreateAppResponse> {
  return request(`/apps?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    raw: { data: zip, contentType: 'application/zip' },
    parser: createAppResponse,
    okStatuses: [201],
  });
}

/** The deploy configuration the builder edits (same shape the API validates). */
export interface EnvironmentInput {
  readonly server: string;
  readonly port: number;
  readonly memoryMb: number;
  readonly pipeline: readonly {
    readonly id: string;
    readonly params?: Readonly<Record<string, string | number | boolean>>;
  }[];
}

const envPath = (app: string, env: string) =>
  `/apps/${encodeURIComponent(app)}/environments/${encodeURIComponent(env)}`;

/** GET /pipeline/modules: what can be added to a pipeline. */
export function listModules(signal?: AbortSignal): Promise<ModuleInfo[]> {
  return request('/pipeline/modules', { parser: moduleListResponse, signal }).then(
    (r) => r.modules,
  );
}

/** GET the latest saved configuration; null if the environment doesn't exist yet. */
export async function getEnvironment(
  app: string,
  env: string,
  signal?: AbortSignal,
): Promise<EnvironmentResponse | null> {
  try {
    return await request(envPath(app, env), { parser: environmentResponse, signal });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** POST .../preview: check a configuration and see its workflow, saving nothing. */
export function previewEnvironment(
  app: string,
  env: string,
  input: EnvironmentInput,
  signal?: AbortSignal,
): Promise<PreviewResponse> {
  return request(`${envPath(app, env)}/preview`, {
    method: 'POST',
    body: input,
    parser: previewResponse,
    signal,
  });
}

/** PUT: save the configuration as the next revision. */
export function saveEnvironment(
  app: string,
  env: string,
  input: EnvironmentInput,
): Promise<EnvironmentResponse> {
  return request(envPath(app, env), { method: 'PUT', body: input, parser: environmentResponse });
}

/** GET /servers: known servers (suggestions for the server field). */
export function listServers(signal?: AbortSignal): Promise<ServerSummary[]> {
  return request('/servers', { parser: serverListResponse, signal }).then((r) => r.servers);
}

/** POST /servers (admin): Terraform runs in the background; poll listServers. */
export function createServer(input: {
  readonly name: string;
  readonly placement: 'private_alb' | 'public_ip';
  readonly instanceType: string;
}): Promise<ServerSummary> {
  return request('/servers', {
    method: 'POST',
    body: input,
    parser: serverSummary,
    okStatuses: [202],
  });
}

/** DELETE /servers/:name (admin): starts the destroy; 409 while apps use it. */
export function deleteServer(name: string): Promise<void> {
  return request(`/servers/${encodeURIComponent(name)}`, { method: 'DELETE', okStatuses: [202] });
}

/** POST .../apply (admin): create access and route, set variables, push the workflow. */
export function startApply(app: string, env: string): Promise<ApplyRun> {
  return request(`${envPath(app, env)}/apply`, {
    method: 'POST',
    parser: applyRunResponse,
    okStatuses: [202],
  });
}

/** GET .../apply: progress of the latest apply; null if none ran since the API started. */
export async function getApply(
  app: string,
  env: string,
  signal?: AbortSignal,
): Promise<ApplyRun | null> {
  try {
    return await request(`${envPath(app, env)}/apply`, { parser: applyRunResponse, signal });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

const configPath = (app: string) => `/apps/${encodeURIComponent(app)}/config`;

/** GET /apps/:name/config: variables (with values) and secret names of the app's repo. */
export function getAppConfig(app: string, signal?: AbortSignal): Promise<AppConfigResponse> {
  return request(configPath(app), { parser: appConfigResponse, signal });
}

/** PUT: add or update variables and secrets (both optional). Secret values are never read back. */
export function putAppConfig(app: string, input: PutAppConfigRequest): Promise<AppConfigResponse> {
  return request(configPath(app), { method: 'PUT', body: input, parser: appConfigResponse });
}

/** DELETE one variable or secret. */
export function deleteAppConfig(
  app: string,
  kind: 'variable' | 'secret',
  key: string,
): Promise<void> {
  return request(`${configPath(app)}/${kind}/${encodeURIComponent(key)}`, {
    method: 'DELETE',
    okStatuses: [204],
  });
}

/** DELETE /apps/:name (admin): backs the app up, removes it everywhere, deletes the repo. */
export function deleteApp(app: string, confirm: string): Promise<ApplyRun> {
  return request(`/apps/${encodeURIComponent(app)}?confirm=${encodeURIComponent(confirm)}`, {
    method: 'DELETE',
    parser: applyRunResponse,
    okStatuses: [202],
  });
}

/** GET /apps/:name/deletion: progress of the deletion; null if none ran since the API started. */
export async function getDeletion(app: string, signal?: AbortSignal): Promise<ApplyRun | null> {
  try {
    return await request(`/apps/${encodeURIComponent(app)}/deletion`, {
      parser: applyRunResponse,
      signal,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

const runtimePath = (app: string, env: string) =>
  `/apps/${encodeURIComponent(app)}/environments/${encodeURIComponent(env)}/runtime-config`;

/** GET: the settings the running app receives (secrets by name only). */
export function getRuntimeConfig(
  app: string,
  env: string,
  signal?: AbortSignal,
): Promise<RuntimeConfigResponse> {
  return request(runtimePath(app, env), { parser: runtimeConfigResponse, signal });
}

/** PUT: add or update runtime settings; they reach the server on the next deploy. */
export function putRuntimeConfig(
  app: string,
  env: string,
  input: PutRuntimeConfigRequest,
): Promise<RuntimeConfigResponse> {
  return request(runtimePath(app, env), {
    method: 'PUT',
    body: input,
    parser: runtimeConfigResponse,
  });
}

/** DELETE one runtime setting. */
export function deleteRuntimeConfig(app: string, env: string, key: string): Promise<void> {
  return request(`${runtimePath(app, env)}/${encodeURIComponent(key)}`, {
    method: 'DELETE',
    okStatuses: [204],
  });
}

/** GET /apps/:name/runs: the latest pipeline runs from GitHub Actions. */
export function getPipelineRuns(app: string, signal?: AbortSignal): Promise<PipelineRunsResponse> {
  return request(`/apps/${encodeURIComponent(app)}/runs`, {
    parser: pipelineRunsResponse,
    signal,
  });
}

/** GET .../status: is the app answering at its URL? */
export function getAppStatus(
  app: string,
  env: string,
  signal?: AbortSignal,
): Promise<AppStatusResponse> {
  return request(`${envPath(app, env)}/status`, { parser: appStatusResponse, signal });
}

/** POST .../rollback (admin): switch the environment back to the previous release. */
export function rollbackApp(app: string, env: string): Promise<RollbackResponse> {
  return request(`${envPath(app, env)}/rollback`, {
    method: 'POST',
    body: {},
    parser: rollbackResponse,
  });
}

/** GET .../logs (developer+): the tail of the app's PM2 logs on its server. */
export function getAppLogs(app: string, env: string, lines = 100): Promise<AppLogsResponse> {
  return request(`${envPath(app, env)}/logs?lines=${String(lines)}`, { parser: appLogsResponse });
}
