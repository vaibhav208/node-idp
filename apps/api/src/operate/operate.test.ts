import { appStatusResponse, rollbackResponse } from '@idp/contracts';
import { createLogger } from '@idp/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import type { App } from '../app.ts';
import { createLogReader, createRollbackRunner } from '../deletion/adapters.ts';
import { createFakeProvider, createMemoryStore } from '../testing/fakes.ts';
import { createOperateService } from './service.ts';
import type { OperateStore } from './store.ts';

const PUBLIC_URL = 'http://127.0.0.1:5173';
const ORIGIN = { origin: PUBLIC_URL };
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function setup(opts: { probe?: number | null; failRollback?: boolean; busy?: boolean } = {}) {
  const rollbacks: string[] = [];
  const logCalls: string[] = [];
  const events: { action: string; error?: string }[] = [];
  const store: OperateStore = {
    load: (name, env) =>
      Promise.resolve(
        name === 'hello' && env === 'dev'
          ? { server: { name: 'web-1', status: 'ready' }, url: 'http://alb.example/hello/' }
          : name === 'fresh'
            ? { server: { name: 'web-1', status: 'ready' }, url: null }
            : name === 'cold'
              ? { server: { name: 'web-2', status: 'provisioning' }, url: null }
              : null,
      ),
    record: (e) => {
      events.push(e);
      return Promise.resolve();
    },
  };
  const service = createOperateService({
    store,
    rollback: (server, name, sha) => {
      if (opts.failRollback) return Promise.reject(new Error('ssm down'));
      rollbacks.push(`${server}:${name}:${sha}`);
      return Promise.resolve();
    },
    probe: () => Promise.resolve(opts.probe === undefined ? 200 : opts.probe),
    logs: (server, name, lines) => {
      logCalls.push(`${server}:${name}:${String(lines)}`);
      return Promise.resolve('line one\nline two\n');
    },
    logger: createLogger({ name: 'api', level: 'silent' }),
    busy: () => opts.busy === true,
    now: () => new Date('2026-12-13T12:00:00Z'),
  });
  const fake = createFakeProvider();
  app = buildApp({
    logger: createLogger({ name: 'api', level: 'silent' }),
    version: '0.0.0',
    checkDatabase: () => Promise.resolve(),
    auth: {
      provider: fake.provider,
      store: createMemoryStore().store,
      sessionSecret: 'x'.repeat(64),
      sessionTtlHours: 8,
      publicUrl: PUBLIC_URL,
      callbackUrl: `${PUBLIC_URL}/api/auth/github/callback`,
      org: 'node-idp-apps',
    },
    operate: { service },
  });
  return { app, fake, rollbacks, events, logCalls };
}

async function signIn(ctx: ReturnType<typeof setup>, orgRole: 'admin' | 'member') {
  ctx.fake.willReturn(() =>
    Promise.resolve({
      identity: { id: orgRole === 'admin' ? 1 : 2, login: orgRole, name: null },
      membership: { status: 'member' as const, orgRole },
      tokenRevoked: true,
    }),
  );
  const start = await ctx.app.inject({ method: 'GET', url: '/auth/github/login' });
  const state = start.cookies.find((c) => c.name.endsWith('idp_oauth'));
  if (!state) throw new Error('no state cookie');
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/auth/github/callback?code=c&state=${state.value.split('.')[0] ?? ''}`,
    cookies: { [state.name]: state.value },
  });
  const session = res.cookies.find((c) => c.name.endsWith('idp_session') && c.value !== '');
  return session ? `${session.name}=${session.value}` : '';
}

describe('operate routes', () => {
  const url = '/apps/hello/environments/dev';

  it('reports up, down and unknown without calling it down when there is no URL yet', async () => {
    let ctx = setup();
    let cookie = await signIn(ctx, 'member');
    let res = await ctx.app.inject({ method: 'GET', url: `${url}/status`, headers: { cookie } });
    expect(appStatusResponse.parse(res.json())).toMatchObject({ state: 'up', statusCode: 200 });
    await app?.close();
    ctx = setup({ probe: 503 });
    cookie = await signIn(ctx, 'member');
    res = await ctx.app.inject({ method: 'GET', url: `${url}/status`, headers: { cookie } });
    expect(res.json()).toMatchObject({ state: 'down', statusCode: 503 });
    await app?.close();
    ctx = setup({ probe: null });
    cookie = await signIn(ctx, 'member');
    res = await ctx.app.inject({ method: 'GET', url: `${url}/status`, headers: { cookie } });
    expect(res.json()).toMatchObject({ state: 'down', statusCode: null });
    const fresh = await ctx.app.inject({
      method: 'GET',
      url: '/apps/fresh/environments/dev/status',
      headers: { cookie },
    });
    expect(fresh.json()).toMatchObject({ state: 'unknown', url: null });
  });

  it('rolls back for admins only, audits it, and defaults to the previous release', async () => {
    const ctx = setup();
    const viewer = await signIn(ctx, 'member');
    const denied = await ctx.app.inject({
      method: 'POST',
      url: `${url}/rollback`,
      headers: { cookie: viewer, ...ORIGIN },
      payload: {},
    });
    expect(denied.statusCode).toBe(403);
    expect(ctx.rollbacks).toEqual([]);
    const admin = await signIn(ctx, 'admin');
    const res = await ctx.app.inject({
      method: 'POST',
      url: `${url}/rollback`,
      headers: { cookie: admin, ...ORIGIN },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(rollbackResponse.parse(res.json()).toSha).toBe('previous');
    expect(ctx.rollbacks).toEqual(['web-1:hello:previous']);
    expect(ctx.events.map((e) => e.action)).toEqual(['app.rolled_back']);
  });

  it('refuses malformed releases, unknown environments, servers not ready and busy apps', async () => {
    const ctx = setup();
    const admin = await signIn(ctx, 'admin');
    const post = (path: string, payload: unknown) =>
      ctx.app.inject({
        method: 'POST',
        url: `${path}/rollback`,
        headers: { cookie: admin, ...ORIGIN },
        payload: payload as object,
      });
    expect((await post(url, { toSha: 'x; rm -rf /' })).statusCode).toBe(400);
    expect((await post('/apps/nope/environments/dev', {})).statusCode).toBe(404);
    expect((await post('/apps/cold/environments/dev', {})).statusCode).toBe(409);
    expect(ctx.rollbacks).toEqual([]);
    await app?.close();
    const busy = setup({ busy: true });
    const cookie = await signIn(busy, 'admin');
    const res = await busy.app.inject({
      method: 'POST',
      url: `${url}/rollback`,
      headers: { cookie, ...ORIGIN },
      payload: {},
    });
    expect(res.statusCode).toBe(409);
    expect(busy.rollbacks).toEqual([]);
  });

  it('records a failed rollback and answers with an error', async () => {
    const ctx = setup({ failRollback: true });
    const admin = await signIn(ctx, 'admin');
    const res = await ctx.app.inject({
      method: 'POST',
      url: `${url}/rollback`,
      headers: { cookie: admin, ...ORIGIN },
      payload: { toSha: 'abc1234' },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(ctx.events).toMatchObject([{ action: 'app.rollback_failed', error: 'ssm down' }]);
  });
});

describe('rollback runner', () => {
  it('passes fixed arguments and rejects anything unusual', async () => {
    const seen: (readonly string[])[] = [];
    const run = createRollbackRunner((_s, args) => {
      seen.push(args);
      return Promise.resolve('');
    });
    await run('web-1', 'hello', 'previous');
    expect(seen[0]).toEqual([
      '-s',
      'web-1',
      '-d',
      'Rollback',
      '-p',
      'AppName=hello',
      '-p',
      'ToSha=previous',
      '-w',
      '300',
    ]);
    await expect(run('web-1; ls', 'hello', 'previous')).rejects.toThrow('invalid server');
    await expect(run('web-1', 'hello', '$(id)')).rejects.toThrow('invalid release');
    await expect(run('web-1', 'a b', 'previous')).rejects.toThrow('invalid app');
    expect(seen).toHaveLength(1);
  });
});

describe('logs', () => {
  const url = '/apps/hello/environments/dev/logs';

  it('is for developers and up; viewers get nothing and the server is not asked', async () => {
    const ctx = setup();
    const viewer = await signIn(ctx, 'member');
    const denied = await ctx.app.inject({ method: 'GET', url, headers: { cookie: viewer } });
    expect(denied.statusCode).toBe(403);
    expect(ctx.logCalls).toEqual([]);
    const admin = await signIn(ctx, 'admin');
    const res = await ctx.app.inject({
      method: 'GET',
      url: `${url}?lines=50`,
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ text: 'line one\nline two\n' });
    expect(ctx.logCalls).toEqual(['web-1:hello:50']);
  });

  it('bounds the line count and reports unknown environments and servers not ready', async () => {
    const ctx = setup();
    const admin = await signIn(ctx, 'admin');
    const get = (path: string) =>
      ctx.app.inject({ method: 'GET', url: path, headers: { cookie: admin } });
    expect((await get(`${url}?lines=5000`)).statusCode).toBe(400);
    expect((await get(`${url}?lines=abc`)).statusCode).toBe(400);
    expect((await get('/apps/nope/environments/dev/logs')).statusCode).toBe(404);
    expect((await get('/apps/cold/environments/dev/logs')).statusCode).toBe(409);
    expect(ctx.logCalls).toEqual([]);
  });

  it('the reader runs a fixed document in raw mode, strips colour codes and rejects odd input', async () => {
    const seen: (readonly string[])[] = [];
    const read = createLogReader((_s, args) => {
      seen.push(args);
      return Promise.resolve('\u001b[32mok\u001b[0m line');
    });
    expect(await read('web-1', 'hello', 100)).toBe('ok line');
    expect(seen[0]).toEqual([
      '-r',
      '-s',
      'web-1',
      '-d',
      'AppLogs',
      '-p',
      'AppName=hello',
      '-p',
      'Lines=100',
      '-w',
      '90',
    ]);
    await expect(read('web-1', 'hello', 9)).rejects.toThrow('invalid line count');
    await expect(read('web-1', 'hello', 501)).rejects.toThrow('invalid line count');
    await expect(read('web-1;x', 'hello', 100)).rejects.toThrow('invalid server');
    await expect(read('web-1', 'a b', 100)).rejects.toThrow('invalid app');
    expect(seen).toHaveLength(1);
  });
});
