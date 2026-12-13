import { errorResponse, serverSummary } from '@idp/contracts';
import type { ServerSummary } from '@idp/contracts';
import { InfrastructureError } from '@idp/domain';
import type { InfrastructureRunner, StackRequest } from '@idp/domain';
import { createLogger } from '@idp/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import type { App } from '../app.ts';
import { createFakeProvider, createMemoryStore } from '../testing/fakes.ts';
import { createServerService } from './service.ts';
import type { ServerStore } from './store.ts';

const PUBLIC_URL = 'http://127.0.0.1:5173';
const ORIGIN = { origin: PUBLIC_URL };
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** In-memory ServerStore that records what happened to each server. */
function memoryServers(
  initial: Record<string, { status: ServerSummary['status']; environments?: number }> = {},
) {
  const rows = new Map<
    string,
    { summary: ServerSummary; environments: number; facts?: unknown; reason?: string }
  >();
  for (const [name, v] of Object.entries(initial)) {
    rows.set(name, {
      summary: {
        name,
        placement: 'private_alb',
        instanceType: 't3.micro',
        status: v.status,
        environments: v.environments ?? 0,
      },
      environments: v.environments ?? 0,
    });
  }
  const store: ServerStore = {
    create: (s) => {
      if (rows.has(s.name)) return Promise.resolve('exists' as const);
      const summary: ServerSummary = {
        name: s.name,
        placement: s.placement,
        instanceType: s.instanceType,
        status: 'provisioning',
        environments: 0,
      };
      rows.set(s.name, { summary, environments: 0 });
      return Promise.resolve(summary);
    },
    find: (name) => Promise.resolve(rows.get(name) ?? null),
    markReady: (name, facts) => {
      const r = rows.get(name);
      if (r) Object.assign(r, { summary: { ...r.summary, status: 'ready' }, facts });
      return Promise.resolve();
    },
    markFailed: (name, reason) => {
      const r = rows.get(name);
      if (r) Object.assign(r, { summary: { ...r.summary, status: 'failed' }, reason });
      return Promise.resolve();
    },
    beginDelete: (name) => {
      const r = rows.get(name);
      if (!r || !['ready', 'failed'].includes(r.summary.status)) return Promise.resolve(false);
      r.summary = { ...r.summary, status: 'deleting' };
      return Promise.resolve(true);
    },
    markDeleted: (name) => {
      const r = rows.get(name);
      if (r) r.summary = { ...r.summary, status: 'deleted' };
      return Promise.resolve();
    },
    failInterrupted: () => Promise.resolve(0),
  };
  return { store, rows };
}

function fakeRunner(behaviour: { fail?: boolean } = {}) {
  const calls: {
    kind: 'apply' | 'destroy';
    stack: string;
    instance: string;
    vars?: StackRequest['vars'];
  }[] = [];
  const runner: InfrastructureRunner = {
    apply: (r) => {
      calls.push({ kind: 'apply', stack: r.stack, instance: r.instance, vars: r.vars });
      return behaviour.fail
        ? Promise.reject(
            new InfrastructureError('failed', 'terraform failed: InsufficientInstanceCapacity'),
          )
        : Promise.resolve({ instance_id: 'i-0abc123', private_ip: '10.42.130.5' });
    },
    destroy: (r) => {
      calls.push({ kind: 'destroy', stack: r.stack, instance: r.instance });
      return behaviour.fail
        ? Promise.reject(new InfrastructureError('failed', 'destroy failed'))
        : Promise.resolve();
    },
  };
  return { runner, calls };
}

function setup(
  initial: Parameters<typeof memoryServers>[0] = {},
  runnerBehaviour: { fail?: boolean } = {},
) {
  const mem = memoryServers(initial);
  const { runner, calls } = fakeRunner(runnerBehaviour);
  const logger = createLogger({ name: 'api', level: 'silent' });
  const service = createServerService({ store: mem.store, runner, logger });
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
    servers: { store: mem.store, service },
  });
  return { app, fake, service, calls, ...mem };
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
const post = (ctx: ReturnType<typeof setup>, cookie: string, payload: unknown) =>
  ctx.app.inject({
    method: 'POST',
    url: '/servers',
    headers: { cookie, ...ORIGIN },
    payload: payload as Record<string, unknown>,
  });
const del = (ctx: ReturnType<typeof setup>, cookie: string, name: string) =>
  ctx.app.inject({ method: 'DELETE', url: `/servers/${name}`, headers: { cookie, ...ORIGIN } });

describe('POST /servers', () => {
  it('answers 202 at once, then provisions in the background and marks the server ready', async () => {
    const ctx = setup();
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await post(ctx, cookie, { name: 'web-1' });

    expect(res.statusCode).toBe(202);
    expect(serverSummary.parse(res.json())).toMatchObject({
      name: 'web-1',
      status: 'provisioning',
      placement: 'private_alb',
      instanceType: 't3.micro',
    });
    await ctx.service.idle();
    expect(ctx.calls[0]).toMatchObject({
      kind: 'apply',
      stack: 'ec2-node-host',
      instance: 'web-1',
      vars: { placement: 'private_alb', instance_type: 't3.micro', az_index: 0, node_major: 24 },
    });
    expect(ctx.rows.get('web-1')?.summary.status).toBe('ready');
    expect(ctx.rows.get('web-1')?.facts).toEqual({
      instanceId: 'i-0abc123',
      privateIp: '10.42.130.5',
    });
  });

  it('records a failure with the reason when Terraform fails', async () => {
    const ctx = setup({}, { fail: true });
    const cookie = await signIn(ctx, 'owner', 'admin');
    await post(ctx, cookie, { name: 'web-1', placement: 'public_ip', instanceType: 't3.small' });
    await ctx.service.idle();
    expect(ctx.rows.get('web-1')?.summary.status).toBe('failed');
    expect(ctx.rows.get('web-1')?.reason).toContain('InsufficientInstanceCapacity');
  });

  it('is for admins only; nothing runs otherwise', async () => {
    const ctx = setup();
    expect((await post(ctx, '', { name: 'web-1' })).statusCode).toBe(401);
    const developer = await signIn(ctx, 'dev', 'member');
    expect((await post(ctx, developer, { name: 'web-1' })).statusCode).toBe(403);
    await ctx.service.idle();
    expect(ctx.calls).toHaveLength(0);
  });

  it.each([
    ['a taken name', { name: 'taken' }, 409],
    ['a bad name', { name: 'Web 1;' }, 400],
    ['an unknown instance type', { name: 'web-2', instanceType: 'p4d.24xlarge' }, 400],
    ['an unknown placement', { name: 'web-2', placement: 'internet' }, 400],
  ])('rejects %s without running Terraform', async (_label, payload, status) => {
    const ctx = setup({ taken: { status: 'ready' } });
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await post(ctx, cookie, payload);
    expect(res.statusCode).toBe(status);
    expect(errorResponse.safeParse(res.json()).success).toBe(true);
    await ctx.service.idle();
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('DELETE /servers/:name', () => {
  it('destroys an idle ready server in the background', async () => {
    const ctx = setup({ 'web-1': { status: 'ready' } });
    const cookie = await signIn(ctx, 'owner', 'admin');
    const res = await del(ctx, cookie, 'web-1');
    expect(res.statusCode).toBe(202);
    expect(serverSummary.parse(res.json()).status).toBe('deleting');
    await ctx.service.idle();
    expect(ctx.calls).toEqual([{ kind: 'destroy', stack: 'ec2-node-host', instance: 'web-1' }]);
    expect(ctx.rows.get('web-1')?.summary.status).toBe('deleted');
  });

  it('refuses while apps run on it, while it is busy, or when it is unknown', async () => {
    const ctx = setup({
      used: { status: 'ready', environments: 2 },
      busy: { status: 'provisioning' },
    });
    const cookie = await signIn(ctx, 'owner', 'admin');
    expect((await del(ctx, cookie, 'used')).statusCode).toBe(409);
    expect((await del(ctx, cookie, 'busy')).statusCode).toBe(409);
    expect((await del(ctx, cookie, 'nope-1')).statusCode).toBe(404);
    const developer = await signIn(ctx, 'dev', 'member');
    expect((await del(ctx, developer, 'used')).statusCode).toBe(403);
    await ctx.service.idle();
    expect(ctx.calls).toHaveLength(0);
  });

  it('marks the server failed when destroy fails, so it can be retried', async () => {
    const ctx = setup({ 'web-1': { status: 'ready' } }, { fail: true });
    const cookie = await signIn(ctx, 'owner', 'admin');
    await del(ctx, cookie, 'web-1');
    await ctx.service.idle();
    expect(ctx.rows.get('web-1')?.summary.status).toBe('failed');
  });
});

describe('bootstrap', () => {
  it('runs the bootstrap before the server becomes ready; a failure marks it failed', async () => {
    for (const fail of [false, true]) {
      const mem = memoryServers();
      await mem.store.create({
        name: 'web-9',
        placement: 'private_alb',
        instanceType: 't3.micro',
        actorId: 'a',
        correlationId: 'c',
      });
      const order: string[] = [];
      const service = createServerService({
        store: mem.store,
        runner: {
          apply: () => {
            order.push('terraform');
            return Promise.resolve({ instance_id: 'i-1' });
          },
          destroy: () => Promise.resolve(),
        },
        logger: createLogger({ name: 'api', level: 'silent' }),
        bootstrap: () => {
          order.push('bootstrap');
          return fail ? Promise.reject(new Error('ssm down')) : Promise.resolve();
        },
      });
      service.provision('web-9', 'private_alb', 't3.micro');
      await service.idle();
      expect(order).toEqual(['terraform', 'bootstrap']);
      expect(mem.rows.get('web-9')?.summary.status).toBe(fail ? 'failed' : 'ready');
    }
  });
});
