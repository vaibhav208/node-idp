import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, getHealth, getReadiness } from './client.ts';

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api client', () => {
  it('calls the API through /api and returns a valid health body', async () => {
    const fetchMock = mockFetch(200, {
      status: 'ok',
      service: 'api',
      version: '0.0.0',
      uptimeSeconds: 12,
    });
    await expect(getHealth()).resolves.toEqual({
      status: 'ok',
      service: 'api',
      version: '0.0.0',
      uptimeSeconds: 12,
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/healthz', expect.anything());
  });

  it('accepts a 503 readiness body (not ready is an answer, not an error)', async () => {
    mockFetch(503, { status: 'not_ready', checks: { database: 'fail' } });
    await expect(getReadiness()).resolves.toEqual({
      status: 'not_ready',
      checks: { database: 'fail' },
    });
  });

  it('turns the error contract into an ApiError with code and request id', async () => {
    mockFetch(404, {
      error: { code: 'NOT_FOUND', message: 'Route not found.', requestId: 'req-1' },
    });
    const error = await getHealth().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'NOT_FOUND', status: 404, requestId: 'req-1' });
  });

  it('rejects a 200 body that breaks the contract', async () => {
    mockFetch(200, { status: 'ok', service: 'api' });
    await expect(getHealth()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('reports an unreachable API as NETWORK', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
    );
    await expect(getHealth()).rejects.toMatchObject({ code: 'NETWORK', status: 0 });
  });

  it('reports a non-contract error as HTTP_ERROR', async () => {
    mockFetch(502, { nope: true });
    await expect(getHealth()).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 502 });
  });
});
