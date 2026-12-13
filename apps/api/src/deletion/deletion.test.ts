import { applyRunResponse } from '@idp/contracts';
import { InfrastructureError, RepositoryHostError } from '@idp/domain';
import type { InfrastructureRunner, RepositoryHost } from '@idp/domain';
import { createLogger } from '@idp/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import type { App } from '../app.ts';
import { configHostStubs } from '../testing/host.ts';
import { createFakeProvider, createMemoryStore } from '../testing/fakes.ts';
import { createBackupWriter, createRemoteDocument, createRuntimeEnv } from './adapters.ts';
import { createDeletionService } from './service.ts';
import type { DeletionStore, DeletionTarget } from './store.ts';

const spec = (server: string) => ({
  server,
  port: 3001,
  memoryMb: 128,
  deployPath: '/var/www/idp/hello',
  modulesRef: 'modules-v0.3.0',
  pipeline: [{ id: 'setup-node', params: {} }],
});
const env = (
  name: string,
  server: string,
  placement: 'private_alb' | 'public_ip' = 'private_alb',
  status = 'ready',
) => ({
  name,
  port: 3001,
  memoryMb: 128,
  deployPath: '/var/www/idp/hello',
  server: { name: server, placement, status },
  revisions: [{ revision: 1, createdAt: new Date('2026-12-13T00:00:00Z'), spec: spec(server) }],
});
const target = (environments = [env('dev', 'web-1')]): DeletionTarget => ({
  app: { id: 'a1', name: 'hello', createdAt: new Date('2026-12-12T00:00:00Z') },
  repository: { owner: 'node-idp-apps', ownerId: 7, name: 'hello', id: 42, defaultBranch: 'main' },
  environments,
});

interface Opts {
  target?: DeletionTarget | null;
  failAt?: 'backup' | 'remote' | 'destroy' | 'repo' | 'remove';
  repoGone?: boolean;
  blocked?: boolean;
}
function setup(opts: Opts = {}) {
  const calls: string[] = [];
  const backups: Map<string, Uint8Array>[] = [];
  const events: string[] = [];
  const removed: unknown[] = [];
  const runner: InfrastructureRunner = {
    apply: () => Promise.reject(new Error('unused')),
    destroy: (r) => {
      calls.push(`destroy:${r.stack}:${r.instance}`);
      return opts.failAt === 'destroy'
        ? Promise.reject(new InfrastructureError('failed', 'tf boom'))
        : Promise.resolve();
    },
  };
  const host: RepositoryHost = {
    ...configHostStubs,
    createRepository: () => Promise.reject(new Error('unused')),
    configureOidc: () => Promise.reject(new Error('unused')),
    commitFiles: () => Promise.reject(new Error('unused')),
    ensureEnvironment: () => Promise.reject(new Error('unused')),
    setVariables: () => Promise.reject(new Error('unused')),
    listVariables: () => Promise.resolve([{ name: 'LOG_LEVEL', value: 'debug' }]),
    listSecretNames: () => Promise.resolve(['DB_PASSWORD']),
    downloadArchive: () => {
      calls.push('archive');
      if (opts.repoGone) return Promise.reject(new RepositoryHostError('not_found', 'gone'));
      return opts.failAt === 'backup'
        ? Promise.reject(new RepositoryHostError('upstream', 'archive failed'))
        : Promise.resolve(new Uint8Array([31, 139, 8]));
    },
    deleteRepository: () => {
      calls.push('delete-repo');
      if (opts.failAt === 'repo')
        return Promise.reject(new RepositoryHostError('upstream', 'delete failed'));
      return opts.repoGone
        ? Promise.reject(new RepositoryHostError('not_found', 'gone'))
        : Promise.resolve();
    },
  };
  const store: DeletionStore = {
    load: () => Promise.resolve(opts.target === undefined ? target() : opts.target),
    record: (e) => {
      events.push(e.action);
      return Promise.resolve();
    },
    remove: (i) => {
      calls.push('db-remove');
      removed.push(i);
      return opts.failAt === 'remove' ? Promise.reject(new Error('db down')) : Promise.resolve();
    },
  };
  const service = createDeletionService({
    blocked: () => opts.blocked === true,
    store,
    runner,
    host,
    remote: (server, document, params) => {
      calls.push(`remote:${server}:${document}:${params.AppName ?? ''}`);
      return opts.failAt === 'remote' ? Promise.reject(new Error('ssm down')) : Promise.resolve();
    },
    writeBackup: (app, files) => {
      calls.push('write-backup');
      backups.push(new Map(files));
      return Promise.resolve({ location: `s3://b/${app}/20261213T000000Z/` });
    },
    logger: createLogger({ name: 'api', level: 'silent' }),
    runtime: {
      list: () =>
        Promise.resolve([
          { name: 'LOG_LEVEL', secret: false, value: 'debug' },
          { name: 'API_KEY', secret: true, value: null },
        ]),
      removeApp: (app) => {
        calls.push(`runtime-remove:${app}`);
        return Promise.resolve();
      },
    },
    retentionDays: 10,
    now: () => new Date('2026-12-13T12:00:00Z'),
  });
  return { service, calls, backups, events, removed };
}
const run = async (t: ReturnType<typeof setup>) => {
  await t.service.start('hello', 'u1', 'c1');
  await t.service.idle();
  return t.service.get('hello');
};

describe('deletion service', () => {
  it('backs up first, then server, infrastructure, repository and database, in that order', async () => {
    const t = setup();
    const result = await run(t);
    expect(result?.state).toBe('succeeded');
    expect(t.calls).toEqual([
      'archive',
      'write-backup',
      'remote:web-1:RemoveApp:hello',
      'destroy:app-route:hello',
      'destroy:app-deploy-access:hello-dev',
      'runtime-remove:hello',
      'delete-repo',
      'db-remove',
    ]);
    expect(t.events).toEqual(['app.deletion_started']);
    expect(t.removed[0]).toMatchObject({
      app: 'hello',
      backup: { location: 's3://b/hello/20261213T000000Z/', expiresAt: '2026-12-23T12:00:00.000Z' },
    });
  });

  it('puts code, configuration and restore notes in the backup, with secret names but never values', async () => {
    const t = setup();
    await run(t);
    const files = t.backups[0];
    expect([...(files?.keys() ?? [])].sort()).toEqual([
      'RESTORE.txt',
      'code.tar.gz',
      'config.json',
    ]);
    const config = JSON.parse(new TextDecoder().decode(files?.get('config.json'))) as Record<
      string,
      unknown
    >;
    expect(config).toMatchObject({
      app: 'hello',
      deletedAt: '2026-12-13T12:00:00.000Z',
      expiresAt: '2026-12-23T12:00:00.000Z',
      variables: [{ name: 'LOG_LEVEL', value: 'debug' }],
      secretNames: ['DB_PASSWORD'],
      environments: [{ name: 'dev', server: 'web-1', revisions: [{ revision: 1 }] }],
    });
    expect(Array.from(files?.get('code.tar.gz') ?? [])).toEqual([31, 139, 8]);
    expect(config).toMatchObject({
      runtimeSettings: {
        dev: [
          { name: 'LOG_LEVEL', secret: false, value: 'debug' },
          { name: 'API_KEY', secret: true, value: null },
        ],
      },
    });
    expect(t.calls).toContain('runtime-remove:hello');
  });

  it('touches nothing if the backup fails', async () => {
    const t = setup({ failAt: 'backup' });
    const result = await run(t);
    expect(result).toMatchObject({ state: 'failed' });
    expect(result?.steps.map((s) => s.status)).toEqual([
      'failed',
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect(t.calls).toEqual(['archive']);
    expect(t.events).toEqual(['app.deletion_started', 'app.deletion_failed']);
  });

  it.each(['remote', 'destroy', 'repo', 'remove'] as const)(
    'stops at a failure in %s and does not run later steps',
    async (failAt) => {
      const t = setup({ failAt });
      expect((await run(t))?.state).toBe('failed');
      const later: Record<typeof failAt, string[]> = {
        remote: ['destroy:app-route:hello', 'delete-repo', 'db-remove'],
        destroy: ['delete-repo', 'db-remove'],
        repo: ['db-remove'],
        remove: [],
      };
      for (const c of later[failAt]) expect(t.calls).not.toContain(c);
      // The backup was written before anything was destroyed.
      expect(t.calls.indexOf('write-backup')).toBe(1);
    },
  );

  it('keeps the database row until the very end, so a failed run can be retried', async () => {
    const t = setup({ failAt: 'repo' });
    await run(t);
    expect(t.removed).toHaveLength(0);
  });

  it('finishes a retry when the repository is already gone', async () => {
    const t = setup({ repoGone: true });
    const result = await run(t);
    expect(result?.state).toBe('succeeded');
    expect(result?.steps[0]?.status).toBe('skipped');
    expect(result?.steps[3]?.status).toBe('skipped');
    expect(t.calls).not.toContain('write-backup');
    expect(t.removed[0]).toMatchObject({ backup: null });
  });

  it('skips servers that are not ready, skips the route for public-IP servers, removes each role', async () => {
    const t = setup({
      target: target([
        env('dev', 'web-1', 'public_ip'),
        env('prod', 'web-2', 'private_alb', 'deleted'),
      ]),
    });
    const result = await run(t);
    expect(result?.state).toBe('succeeded');
    expect(t.calls.filter((c) => c.startsWith('remote'))).toEqual(['remote:web-1:RemoveApp:hello']);
    expect(t.calls.filter((c) => c.startsWith('destroy'))).toEqual([
      'destroy:app-route:hello',
      'destroy:app-deploy-access:hello-dev',
      'destroy:app-deploy-access:hello-prod',
    ]);
  });

  it('refuses a second run while one is going, and reports unknown apps', async () => {
    const t = setup();
    const first = await t.service.start('hello', 'u1', 'c1');
    expect(typeof first).toBe('object');
    expect(await t.service.start('hello', 'u1', 'c2')).toBe('running');
    await t.service.idle();
    expect(await setup({ target: null }).service.start('x', 'u', 'c')).toBe('not_found');
  });
});

describe('deletion and apply exclude each other', () => {
  it('does not delete while an apply is running, and reports its own run', async () => {
    const t = setup({ blocked: true });
    expect(await t.service.start('hello', 'u1', 'c1')).toBe('blocked');
    expect(t.calls).toEqual([]);
    const free = setup();
    expect(free.service.isDeleting('hello')).toBe(false);
    await free.service.start('hello', 'u1', 'c1');
    expect(free.service.isDeleting('hello')).toBe(true);
    await free.service.idle();
  });
});

describe('adapters', () => {
  it('runtime settings: secret values go to stdin only, never into arguments', async () => {
    const seen: { args: readonly string[]; input: string | undefined }[] = [];
    const rt = createRuntimeEnv((_s, args, _t, input) => {
      seen.push({ args, input });
      return Promise.resolve('[{"name":"A","secret":true,"value":"leak"}]');
    });
    await rt.put('hello', 'dev', { LOG: 'x' }, { PW: 'top-secret' });
    expect(seen[0]?.args.join(' ')).not.toContain('top-secret');
    expect(JSON.parse(seen[0]?.input ?? '{}')).toEqual({
      LOG: { value: 'x', secret: false },
      PW: { value: 'top-secret', secret: true },
    });
    expect(await rt.list('hello', 'dev')).toEqual([{ name: 'A', secret: true, value: null }]);
    await expect(rt.put('hello; ls', 'dev', {}, {})).rejects.toThrow('invalid app');
    await expect(rt.put('hello', 'dev', { 'a b': 'x' }, {})).rejects.toThrow('invalid setting');
    await expect(rt.remove('hello', 'dev', 'x; ls')).rejects.toThrow('invalid setting');
  });

  it('runs only known documents, on valid server and app names, with fixed arguments', async () => {
    const seen: (readonly string[])[] = [];
    const remote = createRemoteDocument((_s, args) => {
      seen.push(args);
      return Promise.resolve('');
    });
    await remote('web-1', 'RemoveApp', { AppName: 'hello' });
    expect(seen[0]).toEqual(['-s', 'web-1', '-d', 'RemoveApp', '-p', 'AppName=hello', '-w', '300']);
    await expect(remote('web-1', 'AWS-RunShellScript', { AppName: 'hello' })).rejects.toThrow(
      'not allowed',
    );
    await expect(remote('web-1', 'constructor', { AppName: 'hello' })).rejects.toThrow(
      'not allowed',
    );
    await expect(remote('web-1; ls', 'RemoveApp', { AppName: 'hello' })).rejects.toThrow(
      'invalid server',
    );
    await expect(remote('web-1', 'RemoveApp', { AppName: 'x; rm -rf /' })).rejects.toThrow(
      'invalid document',
    );
    await expect(remote('web-1', 'RemoveApp', { AppName: 'hello', Extra: 'x' })).rejects.toThrow(
      'invalid document',
    );
    expect(seen).toHaveLength(1);
  });

  it('writes the files, uploads the folder, returns the location and cleans up', async () => {
    let folder = '';
    const write = createBackupWriter((_s, args) => {
      folder = args[3] ?? '';
      return Promise.resolve('noise\ns3://idp-backups-1/hello/20261213T000000Z/\n');
    });
    const result = await write('hello', new Map([['config.json', new Uint8Array([123, 125])]]));
    expect(result.location).toBe('s3://idp-backups-1/hello/20261213T000000Z/');
    const { existsSync } = await import('node:fs');
    expect(existsSync(folder)).toBe(false);
    await expect(write('Bad Name', new Map())).rejects.toThrow('invalid app');
    await expect(write('hello', new Map([['../x', new Uint8Array()]]))).rejects.toThrow(
      'invalid backup file',
    );
    await expect(
      createBackupWriter(() => Promise.resolve('uploaded somewhere'))(
        'hello',
        new Map([['a.txt', new Uint8Array([1])]]),
      ),
    ).rejects.toThrow('did not report');
  });
});

describe('deletion routes', () => {
  let app: App | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });
  const ORIGIN = { origin: 'http://127.0.0.1:5173' };

  function routes() {
    const t = setup();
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
        publicUrl: ORIGIN.origin,
        callbackUrl: `${ORIGIN.origin}/api/auth/github/callback`,
        org: 'node-idp-apps',
      },
      deletion: { service: t.service },
    });
    return { ...t, app, fake };
  }
  async function signIn(ctx: ReturnType<typeof routes>, orgRole: 'admin' | 'member') {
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

  it('needs the app name typed back; then 202, progress, and a second delete is refused', async () => {
    const ctx = routes();
    const cookie = await signIn(ctx, 'admin');
    const wrong = await ctx.app.inject({
      method: 'DELETE',
      url: '/apps/hello?confirm=other-app',
      headers: { cookie, ...ORIGIN },
    });
    expect(wrong.statusCode).toBe(400);
    const missing = await ctx.app.inject({
      method: 'DELETE',
      url: '/apps/hello',
      headers: { cookie, ...ORIGIN },
    });
    expect(missing.statusCode).toBe(400);
    expect(ctx.calls).toHaveLength(0);

    const ok = await ctx.app.inject({
      method: 'DELETE',
      url: '/apps/hello?confirm=hello',
      headers: { cookie, ...ORIGIN },
    });
    expect(ok.statusCode).toBe(202);
    expect(applyRunResponse.parse(ok.json()).steps).toHaveLength(5);
    await ctx.service.idle();
    const status = await ctx.app.inject({
      method: 'GET',
      url: '/apps/hello/deletion',
      headers: { cookie },
    });
    expect(applyRunResponse.parse(status.json()).state).toBe('succeeded');
  });

  it('is for admins only', async () => {
    const ctx = routes();
    const member = await signIn(ctx, 'member');
    const denied = await ctx.app.inject({
      method: 'DELETE',
      url: '/apps/hello?confirm=hello',
      headers: { cookie: member, ...ORIGIN },
    });
    expect(denied.statusCode).toBe(403);
    const anon = await ctx.app.inject({
      method: 'DELETE',
      url: '/apps/hello?confirm=hello',
      headers: ORIGIN,
    });
    expect(anon.statusCode).toBe(401);
    expect(ctx.calls).toHaveLength(0);
  });
});
