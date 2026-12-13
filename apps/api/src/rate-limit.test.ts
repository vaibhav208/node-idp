import { errorResponse } from '@idp/contracts';
import { createLogger } from '@idp/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import type { App } from './app.ts';
import { createRateLimiter } from './rate-limit.ts';
import { createFakeProvider, createMemoryStore } from './testing/fakes.ts';

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('createRateLimiter', () => {
  it('allows the budget, then asks the client to wait, per client address', () => {
    let t = 0;
    const check = createRateLimiter({ max: 3, windowMs: 60_000, now: () => t });
    expect([1, 2, 3].map(() => check('1.1.1.1', '/apps'))).toEqual([0, 0, 0]);
    expect(check('1.1.1.1', '/apps')).toBe(60);
    expect(check('2.2.2.2', '/apps')).toBe(0);
    t = 59_000;
    expect(check('1.1.1.1', '/apps')).toBe(1);
    t = 60_000;
    expect(check('1.1.1.1', '/apps')).toBe(0);
  });

  it('gives sign-in routes a fifth of the budget, keeps probes free, and 0 means off', () => {
    const check = createRateLimiter({ max: 10, now: () => 0 });
    expect([1, 2, 3].map(() => check('c', '/auth/github/login'))).toEqual([0, 0, 60]);
    for (let i = 0; i < 50; i += 1) expect(check('c', '/healthz')).toBe(0);
    const off = createRateLimiter({ max: 0, now: () => 0 });
    for (let i = 0; i < 50; i += 1) expect(off('c', '/apps')).toBe(0);
  });
});

describe('rate limit in the API', () => {
  it('answers 429 with Retry-After once over the limit, but never for probes', async () => {
    app = buildApp({
      logger: createLogger({ name: 'api', level: 'silent' }),
      version: '0.0.0',
      checkDatabase: () => Promise.resolve(),
      rateLimitPerMin: 3,
      auth: {
        provider: createFakeProvider().provider,
        store: createMemoryStore().store,
        sessionSecret: 'x'.repeat(64),
        sessionTtlHours: 8,
        publicUrl: 'http://127.0.0.1:5173',
        callbackUrl: 'http://127.0.0.1:5173/api/auth/github/callback',
        org: 'node-idp-apps',
      },
    });
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1)
      codes.push((await app.inject({ method: 'GET', url: '/users' })).statusCode);
    expect(codes).toEqual([401, 401, 401, 429, 429]);
    const limited = await app.inject({ method: 'GET', url: '/users' });
    expect(limited.headers['retry-after']).toBeDefined();
    expect(errorResponse.parse(limited.json()).error.code).toBe('RATE_LIMITED');
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
  });
});
