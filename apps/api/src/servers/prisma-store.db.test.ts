// The Prisma ServerStore against a real, freshly migrated database (pnpm test:db).
import { randomUUID } from 'node:crypto';
import { createPrismaClient } from '@idp/db';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createPrismaServerStore } from './prisma-store.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const prisma = createPrismaClient(inject('databaseUrl'));
const store = createPrismaServerStore(prisma, {
  awsAccountId: '210987654321',
  region: 'ap-south-1',
});
const actorId = randomUUID();
afterAll(async () => {
  await prisma.$disconnect();
});

const create = (name: string) =>
  store.create({
    name,
    placement: 'private_alb',
    instanceType: 't3.micro',
    actorId,
    correlationId: 'req-1',
  });
const status = async (name: string) => (await store.find(name))?.summary.status;
const auditActions = async (name: string) => {
  const row = await prisma.server.findFirstOrThrow({ where: { name } });
  return (
    await prisma.auditEvent.findMany({
      where: { subjectId: row.id },
      orderBy: { occurredAt: 'asc' },
    })
  ).map((a) => a.action);
};

describe('createPrismaServerStore', () => {
  it('creates the AWS account row once and the server in provisioning, with an audit event', async () => {
    expect(await create('srv-store-one')).toMatchObject({
      name: 'srv-store-one',
      status: 'provisioning',
      environments: 0,
    });
    await create('srv-store-two');
    expect(await prisma.awsAccount.count({ where: { accountId: '210987654321' } })).toBe(1);
    expect(await auditActions('srv-store-one')).toEqual(['server.creation_requested']);
  });

  it('reports a taken name', async () => {
    await create('srv-store-dup');
    expect(await create('srv-store-dup')).toBe('exists');
  });

  it('goes provisioning -> ready (with instance facts) -> deleting -> deleted, audited', async () => {
    await create('srv-store-life');
    await store.markReady('srv-store-life', {
      instanceId: 'i-0123456789abcdef0',
      privateIp: '10.42.130.9',
    });
    expect(await status('srv-store-life')).toBe('ready');
    const row = await prisma.server.findFirstOrThrow({ where: { name: 'srv-store-life' } });
    expect(row).toMatchObject({ instanceId: 'i-0123456789abcdef0' });

    expect(await store.beginDelete('srv-store-life', actorId, 'req-2')).toBe(true);
    expect(await status('srv-store-life')).toBe('deleting');
    await store.markDeleted('srv-store-life');
    expect(await store.find('srv-store-life')).toBeNull(); // deleted servers are hidden
    expect(await auditActions('srv-store-life')).toEqual([
      'server.creation_requested',
      'server.ready',
      'server.deletion_requested',
      'server.deleted',
    ]);
  });

  it('only deletes servers that are ready or failed', async () => {
    await create('srv-store-busy');
    expect(await store.beginDelete('srv-store-busy', actorId, 'req-3')).toBe(false);
    await store.markFailed('srv-store-busy', 'boom');
    expect(await store.beginDelete('srv-store-busy', actorId, 'req-3')).toBe(true);
    expect(await store.beginDelete('no-such-srv', actorId, 'req-3')).toBe(false);
  });

  it('lets a deleted server name be used again', async () => {
    await create('srv-store-reuse');
    await store.markReady('srv-store-reuse', {});
    await store.beginDelete('srv-store-reuse', actorId, 'r');
    await store.markDeleted('srv-store-reuse');
    expect(await create('srv-store-reuse')).toMatchObject({ status: 'provisioning' });
  });

  it('marks work interrupted by a restart as failed, with the reason in the audit log', async () => {
    await create('srv-store-cut');
    expect(await store.failInterrupted()).toBeGreaterThanOrEqual(1);
    expect(await status('srv-store-cut')).toBe('failed');
    const row = await prisma.server.findFirstOrThrow({ where: { name: 'srv-store-cut' } });
    const failed = await prisma.auditEvent.findFirstOrThrow({
      where: { subjectId: row.id, action: 'server.failed' },
    });
    expect(JSON.stringify(failed.data)).toContain('interrupted');
  });

  it('keeps the failure reason short', async () => {
    await create('srv-store-long');
    await store.markFailed('srv-store-long', 'x'.repeat(1000));
    const row = await prisma.server.findFirstOrThrow({ where: { name: 'srv-store-long' } });
    const failed = await prisma.auditEvent.findFirstOrThrow({
      where: { subjectId: row.id, action: 'server.failed' },
    });
    expect(JSON.stringify(failed.data).length).toBeLessThan(400);
  });
});
