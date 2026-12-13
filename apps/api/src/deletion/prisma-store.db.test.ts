// The Prisma DeletionStore against a real, freshly migrated database (pnpm test:db).
import { randomUUID } from 'node:crypto';
import type { EnvironmentSpec } from '@idp/contracts';
import { createPrismaClient } from '@idp/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPrismaAppStore } from '../apps/prisma-store.ts';
import { createPrismaDeployStore } from '../deploy/prisma-store.ts';
import { createPrismaDeletionStore } from './prisma-store.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const prisma = createPrismaClient(inject('databaseUrl'));
const store = createPrismaDeletionStore(prisma);
const deploy = createPrismaDeployStore(prisma);
const apps = createPrismaAppStore(prisma);
const actorId = randomUUID();

const spec = (port: number): EnvironmentSpec => ({
  server: 'dlsrv-one',
  port,
  memoryMb: 128,
  deployPath: '/var/www/idp/del-app',
  modulesRef: 'modules-v0.3.0',
  pipeline: [{ id: 'setup-node', params: {} }],
});

beforeAll(async () => {
  const account = await prisma.awsAccount.create({
    data: { accountId: '444444444444', name: 'test', region: 'ap-south-1' },
  });
  await prisma.server.create({
    data: {
      awsAccountId: account.id,
      name: 'dlsrv-one',
      placement: 'public_ip',
      instanceType: 't3.micro',
      status: 'ready',
    },
  });
  await apps.create({
    actorId,
    name: 'del-app',
    correlationId: 'r0',
    repository: {
      id: 9_700_001,
      owner: 'node-idp-apps',
      ownerId: 5,
      name: 'del-app',
      defaultBranch: 'main',
    },
  });
  for (const port of [3201, 3202]) {
    await deploy.save({
      appName: 'del-app',
      environment: 'dev',
      serverName: 'dlsrv-one',
      spec: spec(port),
      actorId,
      correlationId: 'r1',
    });
  }
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('createPrismaDeletionStore', () => {
  it('loads the repository, every environment with all revisions oldest first, and the server', async () => {
    const target = await store.load('del-app');
    expect(target).toMatchObject({
      app: { name: 'del-app' },
      repository: {
        owner: 'node-idp-apps',
        ownerId: 5,
        name: 'del-app',
        id: 9_700_001,
        defaultBranch: 'main',
      },
      environments: [
        {
          name: 'dev',
          port: 3202,
          server: { name: 'dlsrv-one', placement: 'public_ip', status: 'ready' },
        },
      ],
    });
    expect(target?.environments[0]?.revisions.map((r) => r.revision)).toEqual([1, 2]);
    expect(await store.load('no-such-app')).toBeNull();
  });

  it('removes the app, its repository, environments and revisions, and writes app.deleted with the backup', async () => {
    await store.remove({
      app: 'del-app',
      actorId,
      correlationId: 'r9',
      backup: {
        location: 's3://b/del-app/20261213T000000Z/',
        expiresAt: '2026-12-23T00:00:00.000Z',
      },
    });
    expect(await store.load('del-app')).toBeNull();
    expect(await prisma.repository.count({ where: { githubRepo: 'del-app' } })).toBe(0);
    expect(await prisma.environment.count({ where: { deployPath: '/var/www/idp/del-app' } })).toBe(
      0,
    );
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'app.deleted' } });
    expect(event.data).toEqual({
      app: 'del-app',
      backup: {
        location: 's3://b/del-app/20261213T000000Z/',
        expiresAt: '2026-12-23T00:00:00.000Z',
      },
    });
    // The name can be used again.
    expect(await apps.exists('del-app')).toBe(false);
  });
});
