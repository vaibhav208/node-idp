import {
  environmentResponse,
  errorResponse,
  moduleListResponse,
  previewResponse,
  serverListResponse,
} from '@idp/contracts';
import type { EnvironmentSpec } from '@idp/contracts';
import { createLogger } from '@idp/logger';
import { loadCatalog } from '@idp/pipeline-catalog';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildApp } from '../app.ts';
import type { App } from '../app.ts';
import { createFakeProvider, createMemoryStore } from '../testing/fakes.ts';
import type { DeployStore, SaveResult, SaveRevision } from './store.ts';

const PUBLIC_URL = 'http://127.0.0.1:5173';
const ORIGIN = { origin: PUBLIC_URL };
const catalog = loadCatalog(join(import.meta.dirname, '../../../../pipeline-modules'));
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const PIPELINE = [
  { id: 'setup-node', params: { 'node-version': '22' } },
  { id: 'install-deps' },
  { id: 'test' },
  { id: 'upload-artifact' },
];
const body = (extra: Record<string, unknown> = {}) => ({
  server: 'web-1',
  port: 3001,
  memoryMb: 128,
  pipeline: PIPELINE,
  ...extra,
});

function setup(result: SaveResult = { status: 'saved', revision: 1 }) {
  const saved: SaveRevision[] = [];
  let latest: { revision: number; spec: EnvironmentSpec } | null = null;
  const store: DeployStore = {
    save: (input) => {
      saved.push(input);
      if (result.status === 'saved') latest = { revision: result.revision, spec: input.spec };
      return Promise.resolve(result);
    },
    latest: () => Promise.resolve(latest),
    servers: () =>
      Promise.resolve([
        {
          name: 'web-1',
          placement: 'private_alb' as const,
          instanceType: 't3.micro',
          status: 'ready' as const,
          environments: 1,
        },
      ]),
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
    deploy: { store, catalog, platformRepo: 'vaibhav208/node-idp', modulesRef: 'modules-v0.2.0' },
  });
  return { app, fake, saved };
}

async function signIn(ctx: ReturnType<typeof setup>, login: string, orgRole: 'admin' | 'member') {
  ctx.fake.willReturn(() =>
    Promise.resolve({
      identity: { id: orgRole === 'admin' ? 1 : 2, login, name: null },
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

const put = (
  ctx: ReturnType<typeof setup>,
  cookie: string,
  payload: unknown,
  path = '/apps/hello/environments/dev',
) =>
  ctx.app.inject({
    method: 'PUT',
    url: path,
    headers: { cookie, ...ORIGIN },
    payload: payload as Record<string, unknown>,
  });

describe('PUT /apps/:name/environments/:env', () => {
  it('saves a revision with the resolved pipeline and returns the workflow it produces', async () => {
    const ctx = setup({ status: 'saved', revision: 3 });
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await put(ctx, cookie, body({ pipeline: [...PIPELINE].reverse() }));

    expect(res.statusCode).toBe(200);
    const out = environmentResponse.parse(res.json());
    expect(out).toMatchObject({ environment: 'dev', revision: 3 });
    expect(out.spec).toMatchObject({
      server: 'web-1',
      port: 3001,
      memoryMb: 128,
      deployPath: '/var/www/idp/hello',
      modulesRef: 'modules-v0.2.0',
    });
    // Stored in run order, with defaults filled in.
    expect(out.spec.pipeline.map((s) => s.id)).toEqual([
      'setup-node',
      'install-deps',
      'test',
      'upload-artifact',
    ]);
    expect(out.spec.pipeline[1]?.params).toEqual({ 'dev-dependencies': false });
    expect(ctx.saved[0]).toMatchObject({
      appName: 'hello',
      environment: 'dev',
      serverName: 'web-1',
    });

    const doc = parse(out.workflow) as {
      jobs: Record<string, { uses?: string; with?: Record<string, unknown> }>;
    };
    expect(doc.jobs['deploy-dev']?.uses).toBe(
      'vaibhav208/node-idp/.github/workflows/node-deploy.yml@modules-v0.2.0',
    );
    expect(doc.jobs['deploy-dev']?.with).toMatchObject({
      app: 'hello',
      server: 'web-1',
      port: 3001,
      memory_mb: 128,
    });
  });

  it('needs a developer: anonymous 401, viewer 403, nothing saved', async () => {
    const ctx = setup();
    expect((await put(ctx, '', body())).statusCode).toBe(401);
    const viewer = await signIn(ctx, 'dev', 'member');
    expect((await put(ctx, viewer, body())).statusCode).toBe(403);
    expect(ctx.saved).toHaveLength(0);
  });

  it.each([
    [
      'an invalid pipeline (no package module)',
      body({ pipeline: [{ id: 'setup-node' }] }),
      'package module',
    ],
    ['an unknown module', body({ pipeline: [...PIPELINE, { id: 'nope' }] }), 'unknown module'],
    [
      'a bad module parameter, without echoing it',
      body({
        pipeline: [
          { id: 'setup-node', params: { 'node-version': 'x;rm -rf /' } },
          ...PIPELINE.slice(1),
        ],
      }),
      'node-version',
    ],
  ])('rejects %s', async (_label, payload, expected) => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await put(ctx, cookie, payload);
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain(expected);
    expect(res.body).not.toContain('rm -rf');
    expect(ctx.saved).toHaveLength(0);
  });

  it.each([
    ['privileged port', { port: 80 }],
    ['zero memory', { memoryMb: 0 }],
    ['bad server name', { server: 'Web 1;' }],
    ['empty pipeline', { pipeline: [] }],
  ])('rejects %s by schema', async (_label, extra) => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await put(ctx, cookie, body(extra));
    expect(res.statusCode).toBe(400);
    expect(ctx.saved).toHaveLength(0);
  });

  it('rejects a bad environment or app name in the path', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'owner', 'admin');
    expect((await put(ctx, cookie, body(), '/apps/hello/environments/Dev_1')).statusCode).toBe(400);
    expect((await put(ctx, cookie, body(), '/apps/H/environments/dev')).statusCode).toBe(400);
  });

  it.each([
    [{ status: 'no_app' }, 404, 'App not found'],
    [{ status: 'no_server' }, 404, 'Server not found'],
    [{ status: 'port_taken' }, 409, 'port'],
    [{ status: 'path_taken' }, 409, 'already has an environment'],
  ] as const)('maps %j to HTTP %i', async (result, status, text) => {
    const ctx = setup(result);
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await put(ctx, cookie, body());
    expect(res.statusCode).toBe(status);
    expect(errorResponse.parse(res.json()).error.message).toContain(text);
  });
});

describe('GET /apps/:name/environments/:env', () => {
  it('returns the latest saved revision to any signed-in user, 404 before the first save', async () => {
    const ctx = setup({ status: 'saved', revision: 2 });
    const admin = await signIn(ctx, 'owner', 'admin');
    const viewer = await signIn(ctx, 'dev', 'member');
    const get = (cookie: string) =>
      ctx.app.inject({ method: 'GET', url: '/apps/hello/environments/dev', headers: { cookie } });

    expect((await get(viewer)).statusCode).toBe(404);
    expect((await get('')).statusCode).toBe(401);
    await put(ctx, admin, body());
    const res = await get(viewer);
    expect(res.statusCode).toBe(200);
    expect(environmentResponse.parse(res.json()).revision).toBe(2);
  });
});

describe('preview and module list', () => {
  const post = (ctx: ReturnType<typeof setup>, cookie: string, payload: unknown) =>
    ctx.app.inject({
      method: 'POST',
      url: '/apps/hello/environments/dev/preview',
      headers: { cookie, ...ORIGIN },
      payload: payload as Record<string, unknown>,
    });

  it('previews a valid configuration without saving, for any signed-in user', async () => {
    const ctx = setup();
    const viewer = await signIn(ctx, 'dev', 'member');
    const res = await post(ctx, viewer, body());
    expect(res.statusCode).toBe(200);
    const out = previewResponse.parse(res.json());
    expect(out).toMatchObject({ valid: true, problems: [] });
    expect(parse(out.workflow ?? '')).toHaveProperty('jobs.deploy-dev');
    expect(out.spec?.deployPath).toBe('/var/www/idp/hello');
    expect(ctx.saved).toHaveLength(0);
  });

  it('reports pipeline problems as data (200), without echoing values', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await post(
      ctx,
      cookie,
      body({
        pipeline: [
          { id: 'setup-node', params: { 'node-version': 'x;rm' } },
          { id: 'upload-artifact' },
        ],
      }),
    );
    const out = previewResponse.parse(res.json());
    expect(out.valid).toBe(false);
    expect(out.problems.join()).toContain('node-version');
    expect(res.body).not.toContain('x;rm');
    expect(out.workflow).toBeUndefined();
  });

  it('needs a session', async () => {
    const ctx = setup();
    expect((await post(ctx, '', body())).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/pipeline/modules' })).statusCode).toBe(
      401,
    );
  });

  it('lists the catalogue modules with their parameters', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'dev', 'member');
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/pipeline/modules',
      headers: { cookie },
    });
    const { modules } = moduleListResponse.parse(res.json());
    expect(modules.map((m) => m.id).sort()).toEqual([
      'audit',
      'build',
      'check-start-script',
      'format-check',
      'install-deps',
      'lint',
      'prune-dev-deps',
      'setup-node',
      'smoke-test',
      'test',
      'typecheck',
      'upload-artifact',
    ]);
    expect(modules.find((m) => m.id === 'setup-node')?.params['node-version']).toMatchObject({
      default: '24',
      options: ['22', '24'],
    });
  });
});

describe('GET /servers', () => {
  it('lists servers for signed-in users only', async () => {
    const ctx = setup();
    expect((await ctx.app.inject({ method: 'GET', url: '/servers' })).statusCode).toBe(401);
    const viewer = await signIn(ctx, 'dev', 'member');
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/servers',
      headers: { cookie: viewer },
    });
    expect(serverListResponse.parse(res.json()).servers).toEqual([
      {
        name: 'web-1',
        placement: 'private_alb',
        instanceType: 't3.micro',
        status: 'ready',
        environments: 1,
      },
    ]);
  });
});
