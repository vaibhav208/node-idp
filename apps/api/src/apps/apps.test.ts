import { appListResponse, createAppResponse, errorResponse } from '@idp/contracts';
import { RepositoryHostError } from '@idp/domain';
import type { CommitFilesRequest, RepositoryHost } from '@idp/domain';
import { createLogger } from '@idp/logger';
import { strToU8, zipSync } from 'fflate';
import { configHostStubs } from '../testing/host.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import type { App } from '../app.ts';
import { createFakeProvider, createMemoryStore } from '../testing/fakes.ts';
import type { AppStore, NewApp } from './store.ts';

const PUBLIC_URL = 'http://127.0.0.1:5173';
const ORIGIN = { origin: PUBLIC_URL };
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const zip = (files: Record<string, string>) =>
  Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
const goodZip = () =>
  zip({ 'package.json': '{"name":"x"}', 'index.js': 'x', '.github/workflows/evil.yml': 'x' });

function setup(overrides: Partial<RepositoryHost> = {}, existing: string[] = []) {
  const calls: string[] = [];
  const commits: CommitFilesRequest[] = [];
  const created: NewApp[] = [];
  const host: RepositoryHost = {
    createRepository: (r) => {
      calls.push('create');
      return Promise.resolve({
        id: 42,
        ownerId: 7,
        name: r.name,
        fullName: `node-idp-apps/${r.name}`,
        defaultBranch: 'main',
        htmlUrl: `https://github.com/node-idp-apps/${r.name}`,
      });
    },
    commitFiles: (r) => {
      calls.push('commit');
      commits.push(r);
      return Promise.resolve({ sha: 'a'.repeat(40) });
    },
    configureOidc: () => {
      calls.push('oidc');
      return Promise.resolve();
    },
    ensureEnvironment: () => Promise.resolve(),
    setVariables: () => Promise.resolve(),
    ...configHostStubs,
    ...overrides,
  };
  const store: AppStore = {
    exists: (name) => Promise.resolve(existing.includes(name)),
    list: () =>
      Promise.resolve(
        existing.map((name) => ({
          name,
          githubOwner: 'node-idp-apps',
          githubRepo: name,
          createdAt: new Date('2026-12-13T10:00:00Z'),
          environments: ['dev'],
          url: name === 'alpha' ? 'http://alb.example/alpha/' : null,
        })),
      ),
    create: (a) => {
      created.push(a);
      return Promise.resolve({ id: '0195f3a0-0000-7000-8000-000000000001' });
    },
  };
  const fake = createFakeProvider();
  const memory = createMemoryStore();
  app = buildApp({
    logger: createLogger({ name: 'api', level: 'silent' }),
    version: '0.0.0',
    checkDatabase: () => Promise.resolve(),
    auth: {
      provider: fake.provider,
      store: memory.store,
      sessionSecret: 'x'.repeat(64),
      sessionTtlHours: 8,
      publicUrl: PUBLIC_URL,
      callbackUrl: `${PUBLIC_URL}/api/auth/github/callback`,
      org: 'node-idp-apps',
    },
    apps: { host, store, org: 'node-idp-apps', maxZipBytes: 1024 * 1024 },
  });
  return { app, fake, calls, commits, created };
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

const upload = (
  ctx: ReturnType<typeof setup>,
  cookie: string,
  payload: Buffer | string,
  name = 'hello',
  type = 'application/zip',
) =>
  ctx.app.inject({
    method: 'POST',
    url: `/apps?name=${name}`,
    headers: { cookie, ...ORIGIN, 'content-type': type },
    payload,
  });

describe('POST /apps', () => {
  it('creates the repo, commits the files without uploaded workflows, sets OIDC, then records the app', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await upload(ctx, cookie, goodZip());

    expect(res.statusCode).toBe(201);
    expect(createAppResponse.parse(res.json())).toMatchObject({
      name: 'hello',
      fileCount: 2,
      skipped: ['.github/workflows/evil.yml'],
      repositoryUrl: 'https://github.com/node-idp-apps/hello',
    });
    expect(ctx.calls).toEqual(['create', 'commit', 'oidc']);
    expect([...(ctx.commits[0]?.files.keys() ?? [])].sort()).toEqual(['index.js', 'package.json']);
    expect(ctx.created[0]).toMatchObject({
      name: 'hello',
      repository: { id: 42, ownerId: 7, owner: 'node-idp-apps', name: 'hello' },
    });
  });

  it('needs a signed-in developer or admin', async () => {
    const ctx = setup();
    expect((await upload(ctx, '', goodZip())).statusCode).toBe(401);
    const viewer = await signIn(ctx, 'dev', 'member');
    expect((await upload(ctx, viewer, goodZip())).statusCode).toBe(403);
    expect(ctx.calls).toEqual([]);
  });

  it('refuses cross-site uploads', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/apps?name=hello',
      headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/zip' },
      payload: goodZip(),
    });
    expect(res.statusCode).toBe(403);
    expect(ctx.calls).toEqual([]);
  });

  it.each([
    ['a bad ZIP', 'hello', Buffer.from('not a zip'), 400],
    ['a ZIP without package.json', 'hello', zip({ 'a.js': 'x' }), 400],
    ['a bad app name', 'Hello_World', undefined, 400],
    ['a name that already exists', 'taken', undefined, 409],
  ])('rejects %s before touching GitHub', async (_label, name, payload, status) => {
    const ctx = setup({}, ['taken']);
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await upload(ctx, cookie, payload ?? goodZip(), name);
    expect(res.statusCode).toBe(status);
    expect(errorResponse.safeParse(res.json()).success).toBe(true);
    expect(ctx.calls).toEqual([]);
  });

  it('rejects a body that is not a ZIP content type, and one over the size limit', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'owner', 'admin');
    expect((await upload(ctx, cookie, '{}', 'hello', 'application/json')).statusCode).toBe(415);
    expect((await upload(ctx, cookie, Buffer.alloc(1024 * 1024 + 1))).statusCode).toBe(413);
    expect(ctx.calls).toEqual([]);
  });

  it('answers 409 when GitHub already has that repository', async () => {
    const ctx = setup({
      createRepository: () => Promise.reject(new RepositoryHostError('already_exists', 'x')),
    });
    const cookie = await signIn(ctx, 'owner', 'admin');
    expect((await upload(ctx, cookie, goodZip())).statusCode).toBe(409);
  });

  it('answers 502 with a fixed message when GitHub fails, and records nothing', async () => {
    const ctx = setup({
      commitFiles: () => Promise.reject(new RepositoryHostError('upstream', 'secret-detail')),
    });
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await upload(ctx, cookie, goodZip());
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('secret-detail');
    expect(ctx.created).toHaveLength(0);
  });
});

describe('GET /apps', () => {
  it('lists apps for any signed-in user and refuses anonymous requests', async () => {
    const ctx = setup({}, ['alpha', 'beta']);
    expect((await ctx.app.inject({ method: 'GET', url: '/apps' })).statusCode).toBe(401);
    const viewer = await signIn(ctx, 'dev', 'member');
    const res = await ctx.app.inject({ method: 'GET', url: '/apps', headers: { cookie: viewer } });
    expect(res.statusCode).toBe(200);
    expect(appListResponse.parse(res.json()).apps).toEqual([
      {
        name: 'alpha',
        repositoryUrl: 'https://github.com/node-idp-apps/alpha',
        createdAt: '2026-12-13T10:00:00.000Z',
        environments: ['dev'],
        url: 'http://alb.example/alpha/',
      },
      {
        name: 'beta',
        repositoryUrl: 'https://github.com/node-idp-apps/beta',
        createdAt: '2026-12-13T10:00:00.000Z',
        environments: ['dev'],
        url: null,
      },
    ]);
  });
});
