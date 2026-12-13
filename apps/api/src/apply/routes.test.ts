import { applyRunResponse } from '@idp/contracts';
import { createLogger } from '@idp/logger';
import { configHostStubs } from '../testing/host.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import type { App } from '../app.ts';
import { createFakeProvider, createMemoryStore } from '../testing/fakes.ts';
import { createApplyService } from './service.ts';
import type { ApplyTarget } from './store.ts';

const PUBLIC_URL = 'http://127.0.0.1:5173';
const ORIGIN = { origin: PUBLIC_URL };
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const spec = {
  server: 'web-1',
  port: 3001,
  memoryMb: 128,
  deployPath: '/var/www/idp/hello',
  modulesRef: 'modules-v0.2.0',
  pipeline: [{ id: 'setup-node', params: {} }],
};
const target: ApplyTarget = {
  app: { name: 'hello', rank: 0 },
  repository: { owner: 'o', ownerId: 1, name: 'hello', id: 2, defaultBranch: 'main' },
  environment: 'dev',
  spec,
  server: { name: 'web-1', placement: 'private_alb', status: 'ready' },
  environments: [{ name: 'dev', spec }],
};

function setup() {
  const logger = createLogger({ name: 'api', level: 'silent' });
  let started = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = createApplyService({
    store: {
      load: (name) => Promise.resolve(name === 'hello' ? target : null),
      setUrl: () => Promise.resolve(),
      record: () => Promise.resolve(),
    },
    runner: {
      apply: async (r) => {
        started += 1;
        await gate;
        const out: Record<string, string> =
          r.stack === 'app-deploy-access' ? { role_arn: 'arn:aws:iam::1:role/r' } : {};
        return out;
      },
      destroy: () => Promise.resolve(),
    },
    host: {
      createRepository: () => Promise.reject(new Error('unused')),
      configureOidc: () => Promise.reject(new Error('unused')),
      commitFiles: () => Promise.resolve({ sha: 'abcdef123' }),
      ensureEnvironment: () => Promise.resolve(),
      ...configHostStubs,
      listVariables: () => Promise.resolve([]),
      listSecretNames: () => Promise.resolve([]),
      setVariables: () => Promise.resolve(),
    },
    logger,
    region: 'ap-south-1',
    artifactsBucket: 'b',
    documentPrefix: 'IDP',
    platformRepo: 'o/p',
  });
  const fake = createFakeProvider();
  app = buildApp({
    logger,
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
    apply: { service },
  });
  return {
    app,
    fake,
    service,
    release: () => {
      release();
    },
    started: () => started,
  };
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
const url = (name: string) => `/apps/${name}/environments/dev/apply`;

describe('apply routes', () => {
  it('admin: 202 then progress, 409 while running, 404 for an unsaved environment', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'admin');
    const res = await ctx.app.inject({
      method: 'POST',
      url: url('hello'),
      headers: { cookie, ...ORIGIN },
    });
    expect(res.statusCode).toBe(202);
    expect(applyRunResponse.parse(res.json()).state).toBe('running');
    const again = await ctx.app.inject({
      method: 'POST',
      url: url('hello'),
      headers: { cookie, ...ORIGIN },
    });
    expect(again.statusCode).toBe(409);
    ctx.release();
    await ctx.service.idle();
    const status = await ctx.app.inject({ method: 'GET', url: url('hello'), headers: { cookie } });
    expect(applyRunResponse.parse(status.json()).state).toBe('succeeded');
    const missing = await ctx.app.inject({
      method: 'POST',
      url: url('nope-app'),
      headers: { cookie, ...ORIGIN },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('is for admins only: non-admins and anonymous callers start nothing', async () => {
    const ctx = setup();
    const member = await signIn(ctx, 'member');
    const denied = await ctx.app.inject({
      method: 'POST',
      url: url('hello'),
      headers: { cookie: member, ...ORIGIN },
    });
    expect(denied.statusCode).toBe(403);
    const anon = await ctx.app.inject({ method: 'POST', url: url('hello'), headers: ORIGIN });
    expect(anon.statusCode).toBe(401);
    expect(ctx.started()).toBe(0);
  });

  it('status is 404 before any apply', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'admin');
    const res = await ctx.app.inject({ method: 'GET', url: url('hello'), headers: { cookie } });
    expect(res.statusCode).toBe(404);
  });
});
