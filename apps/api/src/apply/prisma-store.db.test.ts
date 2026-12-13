// The Prisma ApplyStore against a real, freshly migrated database (pnpm test:db).
import { randomUUID } from 'node:crypto';
import type { EnvironmentSpec } from '@idp/contracts';
import { createPrismaClient } from '@idp/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPrismaAppStore } from '../apps/prisma-store.ts';
import { createPrismaDeployStore } from '../deploy/prisma-store.ts';
import { createPrismaApplyStore } from './prisma-store.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const prisma = createPrismaClient(inject('databaseUrl'));
const store = createPrismaApplyStore(prisma);
const deploy = createPrismaDeployStore(prisma);
const apps = createPrismaAppStore(prisma);
const actorId = randomUUID();
let repoId = 9_500_000;

const spec = (name: string, port: number, server = 'asrv-one'): EnvironmentSpec => ({
  server,
  port,
  memoryMb: 128,
  deployPath: `/var/www/idp/${name}`,
  modulesRef: 'modules-v0.2.0',
  pipeline: [{ id: 'setup-node', params: {} }],
});

async function createApp(name: string) {
  await apps.create({
    actorId,
    name,
    correlationId: 'r0',
    repository: { id: ++repoId, owner: 'node-idp-apps', ownerId: 77, name, defaultBranch: 'trunk' },
  });
}
const save = (name: string, env: string, port: number, server = 'asrv-one') =>
  deploy.save({
    appName: name,
    environment: env,
    serverName: server,
    spec: spec(name, port, server),
    actorId,
    correlationId: 'r1',
  });

beforeAll(async () => {
  const account = await prisma.awsAccount.create({
    data: { accountId: '555555555555', name: 'test', region: 'ap-south-1' },
  });
  for (const name of ['asrv-one', 'asrv-two']) {
    await prisma.server.create({
      data: {
        awsAccountId: account.id,
        name,
        placement: 'public_ip',
        instanceType: 't3.micro',
        status: 'ready',
      },
    });
  }
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('createPrismaApplyStore', () => {
  it('loads repo ids, the latest spec, the server and all environments; ranks by creation', async () => {
    await createApp('apply-first');
    await createApp('apply-second');
    await save('apply-second', 'dev', 3101);
    await save('apply-second', 'prod', 3102, 'asrv-two');
    await save('apply-second', 'dev', 3103);

    const target = await store.load('apply-second', 'dev');
    expect(target).toMatchObject({
      app: { name: 'apply-second' },
      repository: {
        owner: 'node-idp-apps',
        ownerId: 77,
        name: 'apply-second',
        defaultBranch: 'trunk',
      },
      environment: 'dev',
      spec: { port: 3103 },
      server: { name: 'asrv-one', placement: 'public_ip', status: 'ready' },
    });
    expect(typeof target?.repository.id).toBe('number');
    expect(target?.environments.map((e) => e.name).sort()).toEqual(['dev', 'prod']);
    // Other test files share this database, so only the order is stable.
    await save('apply-first', 'dev', 3104);
    const first = await store.load('apply-first', 'dev');
    expect(first?.app.rank).toBeLessThan(target?.app.rank ?? -1);
  });

  it('remembers where the app answers and the apps list shows it', async () => {
    await createApp('apply-url');
    await save('apply-url', 'dev', 3111);
    expect((await apps.list()).find((a) => a.name === 'apply-url')?.url).toBeNull();
    await store.setUrl('apply-url', 'dev', 'http://alb.example/apply-url/');
    expect((await apps.list()).find((a) => a.name === 'apply-url')?.url).toBe(
      'http://alb.example/apply-url/',
    );
  });

  it('returns null for unknown apps and environments', async () => {
    expect(await store.load('nope-app', 'dev')).toBeNull();
    expect(await store.load('apply-second', 'staging')).toBeNull();
  });

  it('records audit events with the error', async () => {
    await store.record({
      action: 'app.apply_failed',
      app: 'apply-second',
      environment: 'dev',
      actorId,
      correlationId: 'r2',
      error: 'boom',
    });
    const row = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'app.apply_failed' } });
    expect(row.data).toEqual({ environment: 'dev', error: 'boom' });
  });
});
