import { serverSummary } from '@idp/contracts';
import type { PrismaClient } from '@idp/db';
import type { ServerStore } from './store.ts';

export interface PrismaServerStoreOptions {
  readonly awsAccountId: string;
  readonly region: string;
}

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

async function audit(
  db: Tx | PrismaClient,
  action: string,
  serverId: string,
  actorId: string | null,
  correlationId: string | null,
  data: Record<string, string | number | null> = {},
) {
  await db.auditEvent.create({
    data: {
      actorType: actorId ? 'user' : 'system',
      actorId,
      action,
      subjectType: 'server',
      subjectId: serverId,
      correlationId,
      data,
    },
  });
}

export function createPrismaServerStore(
  prisma: PrismaClient,
  options: PrismaServerStoreOptions,
): ServerStore {
  async function accountRowId(db: Tx | PrismaClient): Promise<string> {
    const row = await db.awsAccount.upsert({
      where: { accountId: options.awsAccountId },
      create: { accountId: options.awsAccountId, name: 'platform', region: options.region },
      update: {},
      select: { id: true },
    });
    return row.id;
  }
  const byName = async (db: Tx | PrismaClient, name: string) =>
    db.server.findFirst({ where: { name, status: { not: 'deleted' } } });

  return {
    async create(server) {
      try {
        return await prisma.$transaction(async (tx) => {
          const awsAccountId = await accountRowId(tx);
          // A deleted server's name can be reused: drop the old tombstone row first.
          await tx.server.deleteMany({
            where: { awsAccountId, name: server.name, status: 'deleted' },
          });
          const row = await tx.server.create({
            data: {
              awsAccountId,
              name: server.name,
              placement: server.placement,
              instanceType: server.instanceType,
              status: 'provisioning',
            },
          });
          await audit(
            tx,
            'server.creation_requested',
            row.id,
            server.actorId,
            server.correlationId,
            {
              name: server.name,
              placement: server.placement,
              instanceType: server.instanceType,
            },
          );
          return serverSummary.parse({ ...row, environments: 0 });
        });
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') return 'exists';
        throw error;
      }
    },

    async find(name) {
      const row = await byName(prisma, name);
      if (!row) return null;
      const environments = await prisma.environment.count({ where: { serverId: row.id } });
      return { summary: serverSummary.parse({ ...row, environments }), environments };
    },

    async markReady(name, facts) {
      const row = await byName(prisma, name);
      if (!row) return;
      await prisma.$transaction(async (tx) => {
        await tx.server.update({
          where: { id: row.id },
          data: {
            status: 'ready',
            ...(facts.instanceId ? { instanceId: facts.instanceId } : {}),
            ...(facts.privateIp ? { privateIp: facts.privateIp } : {}),
          },
        });
        await audit(tx, 'server.ready', row.id, null, null, { name });
      });
    },

    async markFailed(name, reason) {
      const row = await byName(prisma, name);
      if (!row) return;
      await prisma.$transaction(async (tx) => {
        await tx.server.update({ where: { id: row.id }, data: { status: 'failed' } });
        await audit(tx, 'server.failed', row.id, null, null, {
          name,
          reason: reason.slice(0, 300),
        });
      });
    },

    async beginDelete(name, actorId, correlationId) {
      const row = await byName(prisma, name);
      if (!row || !['ready', 'failed'].includes(row.status)) return false;
      await prisma.$transaction(async (tx) => {
        await tx.server.update({ where: { id: row.id }, data: { status: 'deleting' } });
        await audit(tx, 'server.deletion_requested', row.id, actorId, correlationId, { name });
      });
      return true;
    },

    async markDeleted(name) {
      const row = await prisma.server.findFirst({ where: { name, status: 'deleting' } });
      if (!row) return;
      await prisma.$transaction(async (tx) => {
        await tx.server.update({
          where: { id: row.id },
          data: { status: 'deleted', instanceId: null, privateIp: null },
        });
        await audit(tx, 'server.deleted', row.id, null, null, { name });
      });
    },

    async failInterrupted() {
      const rows = await prisma.server.findMany({
        where: { status: { in: ['provisioning', 'deleting'] } },
        select: { id: true, name: true },
      });
      for (const row of rows) {
        await prisma.$transaction(async (tx) => {
          await tx.server.update({ where: { id: row.id }, data: { status: 'failed' } });
          await audit(tx, 'server.failed', row.id, null, null, {
            name: row.name,
            reason: 'interrupted by an API restart',
          });
        });
      }
      return rows.length;
    },
  };
}
