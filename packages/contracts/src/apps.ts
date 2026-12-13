import { z } from 'zod';

/** 3-40 chars, a-z 0-9 -, starts with a letter (same rule as the database CHECK). */
export const appName = z.string().regex(/^[a-z][a-z0-9-]{2,39}$/);

/** `POST /apps?name=...` with the ZIP as the request body. */
export const createAppQuery = z.object({ name: appName });

export const createAppResponse = z.object({
  id: z.uuid(),
  name: appName,
  repositoryUrl: z.url(),
  fileCount: z.number().int().nonnegative(),
  /** Entries left out on purpose (OS junk, .git, uploaded workflows). */
  skipped: z.array(z.string()),
});
export type CreateAppResponse = z.infer<typeof createAppResponse>;

export const appSummary = z.object({
  name: appName,
  repositoryUrl: z.url(),
  createdAt: z.iso.datetime(),
  environments: z.array(z.string()),
  /** Where the app answers once applied; null before that (and for public-IP servers). */
  url: z.url().nullable(),
});
export const appListResponse = z.object({ apps: z.array(appSummary) });
export type AppSummary = z.infer<typeof appSummary>;

/**
 * Names of the variables and secrets a user adds to an app's repo. Upper case like
 * environment variables; GITHUB_* and IDP_* are reserved (GitHub's and the platform's own).
 */
export const configName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/)
  .refine((n) => !n.startsWith('GITHUB_') && !n.startsWith('IDP_'), {
    error: 'GITHUB_ and IDP_ are reserved prefixes',
  });
export const configKind = z.enum(['variable', 'secret']);

/** What GitHub holds for the app: variables with values, secrets by name only. */
export const appConfigResponse = z.object({
  variables: z.array(z.object({ name: configName, value: z.string() })),
  secrets: z.array(configName),
});
export type AppConfigResponse = z.infer<typeof appConfigResponse>;

/** Add or update; both parts are optional. Secret values are written to GitHub and never stored here. */
export const putAppConfigRequest = z.object({
  variables: z.record(configName, z.string().max(4096)).default({}),
  secrets: z
    .record(
      configName,
      z
        .string()
        .min(1)
        .max(48 * 1024),
    )
    .default({}),
});
export type PutAppConfigRequest = z.input<typeof putAppConfigRequest>;

/** The latest GitHub Actions runs of the app's pipeline. */
export const pipelineRunsResponse = z.object({
  runs: z.array(
    z.object({
      id: z.number().int(),
      status: z.string(),
      conclusion: z.string().nullable(),
      url: z.url(),
      sha: z.string(),
      branch: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
});
export type PipelineRunsResponse = z.infer<typeof pipelineRunsResponse>;
/** Roll an environment back to the release before the current one, or to a known release. */
export const rollbackRequest = z.object({
  toSha: z
    .string()
    .regex(/^([0-9a-f]{7,64}|previous)$/)
    .default('previous'),
});
export const rollbackResponse = z.object({ toSha: z.string(), finishedAt: z.string() });
export type RollbackRequest = z.infer<typeof rollbackRequest>;
export type RollbackResponse = z.infer<typeof rollbackResponse>;

/** Is the app answering at its URL right now (a plain GET, checked by the API). */
export const appStatusResponse = z.object({
  state: z.enum(['up', 'down', 'unknown']),
  url: z.url().nullable(),
  statusCode: z.number().int().nullable(),
  checkedAt: z.string(),
});
export type AppStatusResponse = z.infer<typeof appStatusResponse>;
/** The tail of the app's PM2 logs, read from the server (developers and up). */
export const appLogsQuery = z.object({
  lines: z.coerce.number().int().min(10).max(500).default(100),
});
export const appLogsResponse = z.object({ text: z.string(), fetchedAt: z.string() });
export type AppLogsResponse = z.infer<typeof appLogsResponse>;
export const appConfigParams = z.object({ name: appName });
export const appConfigItemParams = z.object({
  name: appName,
  kind: configKind,
  key: configName,
});

/** Names the platform sets itself for the running app (or that would break it): never user settings. */
const RUNTIME_RESERVED = new Set([
  'PORT',
  'NODE_ENV',
  'APP_BASE_PATH',
  'NODE_OPTIONS',
  'NODE_PATH',
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'PWD',
  'PM2_HOME',
]);
export const runtimeConfigName = configName.refine(
  (n) => !RUNTIME_RESERVED.has(n) && !n.startsWith('LD_') && !n.startsWith('PM2_'),
  { error: 'This name is set by the platform or would break the app' },
);

/** What the running app gets as environment variables, per environment. Secret values are never returned. */
export const runtimeConfigResponse = z.object({
  items: z.array(z.object({ name: configName, secret: z.boolean(), value: z.string().nullable() })),
});
export type RuntimeConfigResponse = z.infer<typeof runtimeConfigResponse>;

/** Add or update (both optional). Takes effect on the next deploy of that environment. */
export const putRuntimeConfigRequest = z.object({
  variables: z.record(runtimeConfigName, z.string().min(1).max(8192)).default({}),
  secrets: z.record(runtimeConfigName, z.string().min(1).max(8192)).default({}),
});
export type PutRuntimeConfigRequest = z.input<typeof putRuntimeConfigRequest>;

export const runtimeConfigParams = z.object({
  name: appName,
  env: z.string().regex(/^[a-z][a-z0-9-]{1,18}[a-z0-9]$/),
});
export const runtimeConfigItemParams = runtimeConfigParams.extend({ key: configName });
