// The only way the UI talks to the API. Every response is checked against the
// schemas in @idp/contracts, so a contract change shows up as a type error
// here and a mismatch at runtime becomes a clear ApiError, never bad data.
import { errorResponse, healthResponse, readinessResponse } from '@idp/contracts';
import type { HealthResponse, ReadinessResponse } from '@idp/contracts';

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

async function getJson<T>(
  path: string,
  parser: Parser<T>,
  okStatuses: readonly number[],
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      headers: { accept: 'application/json' },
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
    const parsed = parser.safeParse(body);
    if (parsed.success) return parsed.data;
    throw new ApiError('INVALID_RESPONSE', `Unexpected response from ${path}.`, response.status);
  }

  const failure = errorResponse.safeParse(body);
  if (failure.success) {
    const { code, message, requestId } = failure.data.error;
    throw new ApiError(code, message, response.status, requestId);
  }
  throw new ApiError('HTTP_ERROR', `${path} answered ${response.status}.`, response.status);
}

/** GET /healthz: is the API process up? */
export function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return getJson('/healthz', healthResponse, [200], signal);
}

/** GET /readyz: can the API serve traffic? 503 still carries a valid body. */
export function getReadiness(signal?: AbortSignal): Promise<ReadinessResponse> {
  return getJson('/readyz', readinessResponse, [200, 503], signal);
}
