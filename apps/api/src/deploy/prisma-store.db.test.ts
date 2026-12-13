// The Prisma DeployStore against a real, freshly migrated database (pnpm test:db).
import { randomUUID } from 'node:crypto';
import type { EnvironmentSpec } from '@idp/contracts';
import { createPrismaClient } from '@idp/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPrismaAppStore } from '../apps/prisma-store.ts';
import { createPrismaDeployStore } from './prisma-store.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const prisma = createPrismaClient(inject('databaseUrl'));
const store = createPrismaDeployStore(prisma);
const apps = createPrismaAppStore(prisma);
const actorId = randomUUID();
let repoId = 8_000_000;

const spec = (name: string, over: Partial<EnvironmentSpec> = {}): EnvironmentSpec => ({
  server: 'dsrv-one',
  port: 3001,
  memoryMb: 128,
  deployPath: `/var/www/idp/${name}`,
  modulesRef: 'modules-v0.2.0',
  pipeline: [{ id: 'setup-node', params: { 'node-version': '24' } }],
  ...over,
});
const save = (appName: string, environment: string, s: EnvironmentSpec) =>
  store.save({
    appName,
    environment,
    serverName: s.server,
    spec: s,
    actorId,
    correlationId: 'req-1',
  });

async function createApp(name: string) {
  await apps.create({
    actorId,
    name,
    correlationId: 'req-0',
    repository: { id: ++repoId, owner: 'node-idp-apps', ownerId: 1, name, defaultBranch: 'main' },
  });
}

beforeAll(async () => {
  const account = await prisma.awsAccount.create({
    data: { accountId: '123456789012', name: 'test', region: 'ap-south-1' },
  });
  for (const name of ['dsrv-one', 'dsrv-two']) {
    await prisma.server.create({
      data: { awsAccountId: account.id, name, placement: 'private_alb', instanceType: 't3.micro' },
    });
  }
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('createPrismaDeployStore', () => {
  it('creates the environment on the first save and numbers revisions 1, 2, 3', async () => {
    await createApp('deploy-one');
    expect(await save('deploy-one', 'dev', spec('deploy-one'))).toEqual({
      status: 'saved',
      revision: 1,
    });
    expect(await save('deploy-one', 'dev', spec('deploy-one', { memoryMb: 256 }))).toEqual({
      status: 'saved',
      revision: 2,
    });
    expect(await save('deploy-one', 'dev', spec('deploy-one', { port: 3005 }))).toEqual({
      status: 'saved',
      revision: 3,
    });

    const env = await prisma.environment.findFirstOrThrow({
      where: { name: 'dev', application: { name: 'deploy-one' } },
    });
    expect(env).toMatchObject({ port: 3005, memoryMb: 128, deployPath: '/var/www/idp/deploy-one' });
    const latest = await store.latest('deploy-one', 'dev');
    expect(latest?.revision).toBe(3);
    expect(latest?.spec.port).toBe(3005);
    expect(await prisma.specRevision.count({ where: { environmentId: env.id } })).toBe(3);
  });

  it('records app.spec_saved in the audit log with the actor', async () => {
    await createApp('deploy-two');
    await save('deploy-two', 'dev', spec('deploy-two', { port: 3010 }));
    const app = await prisma.application.findUniqueOrThrow({ where: { name: 'deploy-two' } });
    const audit = await prisma.auditEvent.findMany({
      where: { subjectId: app.id, action: 'app.spec_saved' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId, correlationId: 'req-1' });
  });

  it('keeps each environment of an app on its own revision counter', async () => {
    await createApp('deploy-three');
    expect(await save('deploy-three', 'dev', spec('deploy-three', { port: 3020 }))).toMatchObject({
      revision: 1,
    });
    expect(
      await save('deploy-three', 'prod', spec('deploy-three', { server: 'dsrv-two', port: 3020 })),
    ).toMatchObject({ revision: 1 });
  });

  it('reports a port already used on the server by another app', async () => {
    await createApp('deploy-four');
    await createApp('deploy-five');
    await save('deploy-four', 'dev', spec('deploy-four', { port: 3030 }));
    expect(await save('deploy-five', 'dev', spec('deploy-five', { port: 3030 }))).toEqual({
      status: 'port_taken',
    });
    // nothing half-written for the failed save
    expect(await store.latest('deploy-five', 'dev')).toBeNull();
  });

  it('reports the same app deployed twice on one server (same deploy path)', async () => {
    await createApp('deploy-six');
    await save('deploy-six', 'dev', spec('deploy-six', { port: 3040 }));
    expect(await save('deploy-six', 'prod', spec('deploy-six', { port: 3041 }))).toEqual({
      status: 'path_taken',
    });
  });

  it('reports unknown apps and servers', async () => {
    expect(await save('no-such-app', 'dev', spec('no-such-app'))).toEqual({ status: 'no_app' });
    await createApp('deploy-seven');
    expect(await save('deploy-seven', 'dev', spec('deploy-seven', { server: 'nope-srv' }))).toEqual(
      { status: 'no_server' },
    );
  });

  it('returns null for an unknown environment', async () => {
    expect(await store.latest('deploy-one', 'staging')).toBeNull();
  });

  it('lists servers with how many environments use them, hiding deleted ones', async () => {
    await createApp('deploy-eight');
    await save('deploy-eight', 'dev', spec('deploy-eight', { server: 'dsrv-two', port: 3050 }));
    const account = await prisma.awsAccount.findFirstOrThrow();
    await prisma.server.create({
      data: {
        awsAccountId: account.id,
        name: 'dsrv-gone',
        placement: 'public_ip',
        instanceType: 't3.micro',
        status: 'deleted',
      },
    });
    const list = await store.servers();
    expect(list.find((s) => s.name === 'dsrv-two')).toMatchObject({
      placement: 'private_alb',
      status: 'pending',
    });
    expect(list.find((s) => s.name === 'dsrv-two')?.environments).toBeGreaterThanOrEqual(1);
    expect(list.find((s) => s.name === 'dsrv-one')).toBeDefined();
    expect(list.find((s) => s.name === 'dsrv-gone')).toBeUndefined();
  });
});
