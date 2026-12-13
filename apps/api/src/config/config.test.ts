import { appConfigResponse } from '@idp/contracts';
import type { RepositoryHost } from '@idp/domain';
import { createLogger } from '@idp/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import type { App } from '../app.ts';
import { createFakeProvider, createMemoryStore } from '../testing/fakes.ts';
import type { RuntimeEnv } from '../deletion/adapters.ts';
import type { ConfigStore } from './store.ts';

const PUBLIC_URL = 'http://127.0.0.1:5173';
const ORIGIN = { origin: PUBLIC_URL };
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function setup() {
  const variables = new Map<string, string>([
    ['IDP_AWS_REGION', 'ap-south-1'],
    ['NODE_ENV_NAME', 'staging'],
  ]);
  const secrets = new Map<string, string>([['IDP_HIDDEN', 'x']]);
  const events: unknown[] = [];
  const host: RepositoryHost = {
    createRepository: () => Promise.reject(new Error('unused')),
    configureOidc: () => Promise.reject(new Error('unused')),
    commitFiles: () => Promise.reject(new Error('unused')),
    ensureEnvironment: () => Promise.reject(new Error('unused')),
    setVariables: (_r, v) => {
      for (const [k, val] of Object.entries(v)) variables.set(k, val);
      return Promise.resolve();
    },
    listVariables: () => Promise.resolve([...variables].map(([name, value]) => ({ name, value }))),
    listSecretNames: () => Promise.resolve([...secrets.keys()]),
    setSecrets: (_r, s) => {
      for (const [k, val] of Object.entries(s)) secrets.set(k, val);
      return Promise.resolve();
    },
    deleteVariable: (_r, n) => {
      variables.delete(n);
      return Promise.resolve();
    },
    deleteRepository: () => Promise.reject(new Error('unused')),
    downloadArchive: () => Promise.reject(new Error('unused')),
    listRuns: () =>
      Promise.resolve([
        {
          id: 9,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/node-idp-apps/hello/actions/runs/9',
          sha: 'abc1234',
          branch: 'main',
          createdAt: '2026-12-13T10:00:00Z',
        },
      ]),
    deleteSecret: (_r, n) => {
      secrets.delete(n);
      return Promise.resolve();
    },
  };
  const store: ConfigStore = {
    repoOf: (name) => Promise.resolve(name === 'hello' ? 'hello' : null),
    record: (e) => {
      events.push(e);
      return Promise.resolve();
    },
  };
  const runtimeItems = new Map<string, { secret: boolean; value: string }>();
  const runtime: RuntimeEnv = {
    list: () =>
      Promise.resolve(
        [...runtimeItems].map(([name, i]) => ({
          name,
          secret: i.secret,
          value: i.secret ? null : i.value,
        })),
      ),
    put: (_a, _e, v, sec) => {
      for (const [k, val] of Object.entries(v)) runtimeItems.set(k, { secret: false, value: val });
      for (const [k, val] of Object.entries(sec)) runtimeItems.set(k, { secret: true, value: val });
      return Promise.resolve();
    },
    remove: (_a, _e, n) => {
      runtimeItems.delete(n);
      return Promise.resolve();
    },
    removeApp: () => Promise.resolve(),
  };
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
    config: { host, store, runtime },
  });
  return { app, fake, variables, secrets, events, runtimeItems };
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

describe('app config routes', () => {
  it('lists variables with values and secrets by name, hiding platform-managed ones', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'member');
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/apps/hello/config',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(appConfigResponse.parse(res.json())).toEqual({
      variables: [{ name: 'NODE_ENV_NAME', value: 'staging' }],
      secrets: [],
    });
  });

  it('adds variables and secrets, audits names only, and never returns a secret value', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'admin');
    const res = await ctx.app.inject({
      method: 'PUT',
      url: '/apps/hello/config',
      headers: { cookie, ...ORIGIN },
      payload: { variables: { LOG_LEVEL: 'debug' }, secrets: { DB_PASSWORD: 'p@ss-secret' } },
    });
    expect(res.statusCode).toBe(200);
    expect(ctx.secrets.get('DB_PASSWORD')).toBe('p@ss-secret');
    expect(ctx.variables.get('LOG_LEVEL')).toBe('debug');
    expect(res.body).not.toContain('p@ss-secret');
    expect(JSON.stringify(ctx.events)).not.toContain('p@ss-secret');
    expect(ctx.events[0]).toMatchObject({
      action: 'app.config_changed',
      data: { variables: ['LOG_LEVEL'], secrets: ['DB_PASSWORD'] },
    });
    expect(appConfigResponse.parse(res.json()).secrets).toEqual(['DB_PASSWORD']);
  });

  it('lists the pipeline runs for viewers; unknown apps are 404', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'member');
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/apps/hello/runs',
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ runs: [{ id: 9, conclusion: 'success', sha: 'abc1234' }] });
    const none = await ctx.app.inject({
      method: 'GET',
      url: '/apps/nope/runs',
      headers: { cookie },
    });
    expect(none.statusCode).toBe(404);
    const anon = await ctx.app.inject({ method: 'GET', url: '/apps/hello/runs' });
    expect(anon.statusCode).toBe(401);
  });

  it('refuses reserved and malformed names, and writes nothing', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'admin');
    for (const payload of [
      { variables: { IDP_AWS_REGION: 'evil' } },
      { secrets: { GITHUB_TOKEN: 'x' } },
      { variables: { 'lower case': 'x' } },
    ]) {
      const res = await ctx.app.inject({
        method: 'PUT',
        url: '/apps/hello/config',
        headers: { cookie, ...ORIGIN },
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    expect(ctx.variables.get('IDP_AWS_REGION')).toBe('ap-south-1');
    expect(ctx.secrets.size).toBe(1);
    expect(ctx.events).toHaveLength(0);
  });

  it('is for developers and up; viewers and anonymous callers change nothing', async () => {
    const ctx = setup();
    const viewer = await signIn(ctx, 'member');
    const put = await ctx.app.inject({
      method: 'PUT',
      url: '/apps/hello/config',
      headers: { cookie: viewer, ...ORIGIN },
      payload: { variables: { A: '1' } },
    });
    expect(put.statusCode).toBe(403);
    const del = await ctx.app.inject({
      method: 'DELETE',
      url: '/apps/hello/config/variable/NODE_ENV_NAME',
      headers: { cookie: viewer, ...ORIGIN },
    });
    expect(del.statusCode).toBe(403);
    const anon = await ctx.app.inject({ method: 'GET', url: '/apps/hello/config' });
    expect(anon.statusCode).toBe(401);
    expect(ctx.variables.has('A')).toBe(false);
    expect(ctx.variables.has('NODE_ENV_NAME')).toBe(true);
  });

  it('deletes by kind and name; unknown apps are 404', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'admin');
    const del = await ctx.app.inject({
      method: 'DELETE',
      url: '/apps/hello/config/variable/NODE_ENV_NAME',
      headers: { cookie, ...ORIGIN },
    });
    expect(del.statusCode).toBe(204);
    expect(ctx.variables.has('NODE_ENV_NAME')).toBe(false);
    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/apps/nope-app/config',
      headers: { cookie },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('runtime settings: developers write, secrets never come back, audit has names only', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'admin');
    const url = '/apps/hello/environments/dev/runtime-config';
    const res = await ctx.app.inject({
      method: 'PUT',
      url,
      headers: { cookie, ...ORIGIN },
      payload: { variables: { LOG_LEVEL: 'debug' }, secrets: { DB_PASSWORD: 'rt-secret-1' } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      items: [
        { name: 'LOG_LEVEL', secret: false, value: 'debug' },
        { name: 'DB_PASSWORD', secret: true, value: null },
      ],
    });
    expect(res.body).not.toContain('rt-secret-1');
    expect(JSON.stringify(ctx.events)).not.toContain('rt-secret-1');
    expect(ctx.events[0]).toMatchObject({ data: { scope: 'runtime:dev' } });
    const del = await ctx.app.inject({
      method: 'DELETE',
      url: `${url}/LOG_LEVEL`,
      headers: { cookie, ...ORIGIN },
    });
    expect(del.statusCode).toBe(204);
    expect(ctx.runtimeItems.has('LOG_LEVEL')).toBe(false);
  });

  it('runtime settings: refuse names the platform owns, viewers cannot write, unknown app is 404', async () => {
    const ctx = setup();
    const admin = await signIn(ctx, 'admin');
    const url = '/apps/hello/environments/dev/runtime-config';
    for (const name of ['PORT', 'NODE_ENV', 'PM2_HOME', 'LD_PRELOAD']) {
      const bad = await ctx.app.inject({
        method: 'PUT',
        url,
        headers: { cookie: admin, ...ORIGIN },
        payload: { variables: { [name]: 'x' }, secrets: {} },
      });
      expect(bad.statusCode).toBe(400);
    }
    expect(ctx.runtimeItems.size).toBe(0);
    const viewer = await signIn(ctx, 'member');
    const denied = await ctx.app.inject({
      method: 'PUT',
      url,
      headers: { cookie: viewer, ...ORIGIN },
      payload: { variables: { A: 'b' }, secrets: {} },
    });
    expect(denied.statusCode).toBe(403);
    const read = await ctx.app.inject({ method: 'GET', url, headers: { cookie: viewer } });
    expect(read.statusCode).toBe(200);
    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/apps/nope/environments/dev/runtime-config',
      headers: { cookie: admin },
    });
    expect(missing.statusCode).toBe(404);
  });
});
