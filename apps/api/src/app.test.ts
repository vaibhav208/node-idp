import { errorResponse, healthResponse, readinessResponse } from '@idp/contracts';
import { createLogger, getLogContext } from '@idp/logger';
import { startTelemetry } from '@idp/telemetry';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from './app.ts';
import type { App, AppOptions } from './app.ts';
import { HttpError } from './errors.ts';
import { createFakeProvider, createMemoryStore } from './testing/fakes.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function setup(overrides: Partial<AppOptions> = {}) {
  const logs: Record<string, unknown>[] = [];
  const logger = createLogger({
    name: 'api',
    level: 'debug',
    destination: {
      write: (line: string) => logs.push(JSON.parse(line) as Record<string, unknown>),
    },
  });
  app = buildApp({
    logger,
    version: '1.2.3',
    checkDatabase: () => Promise.resolve(),
    readinessTimeoutMs: 50,
    auth: {
      provider: createFakeProvider().provider,
      store: createMemoryStore().store,
      sessionSecret: 's'.repeat(64),
      sessionTtlHours: 8,
      publicUrl: 'http://127.0.0.1:5173',
      callbackUrl: 'http://127.0.0.1:5173/api/auth/github/callback',
      org: 'node-idp-apps',
    },
    ...overrides,
  });
  return { app, logs };
}

describe('GET /healthz', () => {
  it('returns the health contract with a generated request ID', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'GET', url: '/healthz' });

    expect(res.statusCode).toBe(200);
    expect(healthResponse.parse(res.json())).toMatchObject({
      status: 'ok',
      service: 'api',
      version: '1.2.3',
    });
    expect(res.headers['x-request-id']).toMatch(UUID);
  });

  it('reuses a well-formed incoming X-Request-Id', async () => {
    const { app } = setup();
    const res = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'abc-123.x' },
    });

    expect(res.headers['x-request-id']).toBe('abc-123.x');
  });

  it.each([['has space'], ['a'.repeat(129)], ['x";{}']])(
    'replaces a malformed X-Request-Id %j',
    async (header) => {
      const { app } = setup();
      const res = await app.inject({
        method: 'GET',
        url: '/healthz',
        headers: { 'x-request-id': header },
      });

      expect(res.headers['x-request-id']).toMatch(UUID);
    },
  );
});

describe('GET /readyz', () => {
  it('is ready when the database answers', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'GET', url: '/readyz' });

    expect(res.statusCode).toBe(200);
    expect(readinessResponse.parse(res.json())).toEqual({
      status: 'ready',
      checks: { database: 'ok' },
    });
  });

  it('returns 503 when the database check fails', async () => {
    const { app } = setup({ checkDatabase: () => Promise.reject(new Error('connection refused')) });
    const res = await app.inject({ method: 'GET', url: '/readyz' });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'not_ready', checks: { database: 'fail' } });
  });

  it('returns 503 when the database check hangs past the timeout', async () => {
    const { app } = setup({ checkDatabase: () => new Promise(() => undefined) });
    const started = Date.now();
    const res = await app.inject({ method: 'GET', url: '/readyz' });

    expect(res.statusCode).toBe(503);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('errors', () => {
  it('returns a structured 404 for unknown routes', async () => {
    const { app } = setup();
    const res = await app.inject({
      method: 'GET',
      url: '/nope',
      headers: { 'x-request-id': 'req-404' },
    });

    expect(res.statusCode).toBe(404);
    expect(errorResponse.parse(res.json())).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route not found', requestId: 'req-404' },
    });
  });

  it('returns VALIDATION_FAILED with field paths but never the rejected values', async () => {
    const { app } = setup();
    app.post(
      '/echo',
      { schema: { body: z.object({ name: z.string().min(3), port: z.number().int() }) } },
      (request) => request.body,
    );
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      payload: { name: 'secret-value-xy'.slice(0, 2), port: 'not-a-number-secret' },
    });

    expect(res.statusCode).toBe(400);
    const parsed = errorResponse.parse(res.json());
    expect(parsed.error.code).toBe('VALIDATION_FAILED');
    expect(parsed.error.issues?.map((i) => i.path)).toEqual(['body.name', 'body.port']);
    expect(res.body).not.toContain('secret');
  });

  it('does not echo malformed JSON back to the client', async () => {
    const { app } = setup();
    app.post('/echo', (request) => request.body);
    const res = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{"token": "secret-in-bad-json"',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: { code: 'BAD_REQUEST', message: 'Malformed request' },
    });
    expect(res.body).not.toContain('secret');
  });

  it('shows HttpError messages', async () => {
    const { app } = setup();
    app.get('/conflict', () => {
      throw new HttpError(409, 'CONFLICT', 'Port 3000 is already used on web-1');
    });
    const res = await app.inject({ method: 'GET', url: '/conflict' });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: { code: 'CONFLICT', message: 'Port 3000 is already used on web-1' },
    });
  });

  it('hides unexpected errors from the client and logs them with the request ID', async () => {
    const { app, logs } = setup();
    app.get('/boom', () => {
      throw new Error('db password=hunter2 leaked in message');
    });
    const res = await app.inject({
      method: 'GET',
      url: '/boom',
      headers: { 'x-request-id': 'req-500' },
    });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: { code: 'INTERNAL', message: 'Internal server error', requestId: 'req-500' },
    });
    expect(res.body).not.toContain('hunter2');
    expect(logs.find((l) => l.msg === 'unhandled error')).toMatchObject({
      level: 'error',
      requestId: 'req-500',
    });
  });

  it('returns 500 when a response breaks its contract', async () => {
    const { app } = setup();
    app.get('/bad', { schema: { response: { 200: z.object({ ok: z.literal(true) }) } } }, () => ({
      ok: false as unknown as true,
    }));
    const res = await app.inject({ method: 'GET', url: '/bad' });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ error: { code: 'INTERNAL' } });
  });
});

describe('logging', () => {
  it('puts the request ID on request logs and on logs from code without request.log', async () => {
    const { app, logs } = setup();
    const root = app.log;
    app.get('/ctx', async () => {
      await new Promise((resolve) => setImmediate(resolve));
      root.info('from domain code');
      return { requestId: getLogContext().requestId };
    });
    const res = await app.inject({
      method: 'GET',
      url: '/ctx',
      headers: { 'x-request-id': 'req-ctx' },
    });

    expect(res.json()).toEqual({ requestId: 'req-ctx' });
    const lines = logs.filter((l) => l.requestId === 'req-ctx').map((l) => l.msg);
    expect(lines).toEqual(
      expect.arrayContaining(['incoming request', 'from domain code', 'request completed']),
    );
    for (const line of logs.filter((l) => l.msg === 'incoming request')) {
      expect(JSON.stringify(line).match(/"requestId"/g)).toHaveLength(1);
    }
  });
});

describe('request metrics', () => {
  it('records duration by route pattern, method and status, never the raw URL', async () => {
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    const telemetry = startTelemetry({ serviceName: 'api', environment: 'local', reader });
    const { app } = setup({ meter: telemetry.meter });

    await app.inject({ method: 'GET', url: '/healthz?token=secret-value' });
    await app.inject({ method: 'GET', url: '/nope/123' });
    await telemetry.flush();

    const metric = exporter
      .getMetrics()
      .flatMap((batch) => batch.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .find((m) => m.descriptor.name === 'http.server.request.duration');
    const points = metric?.dataPoints.map((p) => p.attributes) ?? [];
    expect(points).toContainEqual({
      'http.request.method': 'GET',
      'http.route': '/healthz',
      'http.response.status_code': 200,
    });
    expect(points).toContainEqual({
      'http.request.method': 'GET',
      'http.route': 'unmatched',
      'http.response.status_code': 404,
    });
    expect(JSON.stringify(points)).not.toContain('secret-value');
    await telemetry.shutdown();
  });
});
