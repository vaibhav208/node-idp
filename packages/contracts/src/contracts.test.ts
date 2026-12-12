import { describe, expect, it } from 'vitest';
import { errorResponse, healthResponse, readinessResponse } from './index.ts';

describe('contracts', () => {
  it('accepts a valid error response and rejects unknown codes', () => {
    const ok = { error: { code: 'NOT_FOUND', message: 'Route not found', requestId: 'r1' } };

    expect(errorResponse.parse(ok)).toEqual(ok);
    expect(errorResponse.safeParse({ error: { ...ok.error, code: 'OOPS' } }).success).toBe(false);
  });

  it('describes health and readiness', () => {
    expect(
      healthResponse.safeParse({ status: 'ok', service: 'api', version: '0.0.0', uptimeSeconds: 1 })
        .success,
    ).toBe(true);
    expect(
      readinessResponse.safeParse({ status: 'not_ready', checks: { database: 'fail' } }).success,
    ).toBe(true);
    expect(readinessResponse.safeParse({ status: 'ready', checks: {} }).success).toBe(false);
  });
});
