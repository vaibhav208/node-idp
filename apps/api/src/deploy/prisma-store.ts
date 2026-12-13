import { environmentSpec, serverSummary } from '@idp/contracts';
import type { PrismaClient } from '@idp/db';
import type { DeployStore } from './store.ts';

/** Unique violations: which constraint tells us what to say. */
function conflictOf(error: unknown): 'port_taken' | 'path_taken' | undefined {
  if ((error as { code?: string }).code !== 'P2002') return undefined;
  const target = JSON.stringify((error as { meta?: unknown }).meta ?? '');
  return /deploy_path/i.test(target) ? 'path_taken' : 'port_taken';
}

export function createPrismaDeployStore(prisma: PrismaClient): DeployStore {
  return {
    async save(input) {
      try {
        return await prisma.$transaction(async (tx) => {
          const app = await tx.application.findUnique({
            where: { name: input.appName },
            select: { id: true },
          });
          if (!app) return { status: 'no_app' as const };
          const server = await tx.server.findFirst({
            where: { name: input.serverName },
            select: { id: true },
          });
          if (!server) return { status: 'no_server' as const };

          const fields = {
            serverId: server.id,
            port: input.spec.port,
            deployPath: input.spec.deployPath,
            memoryMb: input.spec.memoryMb,
          };
          const environment = await tx.environment.upsert({
            where: { applicationId_name: { applicationId: app.id, name: input.environment } },
            create: { applicationId: app.id, name: input.environment, ...fields },
            update: fields,
            select: { id: true },
          });
          const last = await tx.specRevision.aggregate({
            where: { environmentId: environment.id },
            _max: { revision: true },
          });
          const revision = (last._max.revision ?? 0) + 1;
          await tx.specRevision.create({
            data: {
              environmentId: environment.id,
              revision,
              spec: input.spec,
              createdBy: input.actorId,
            },
          });
          await tx.auditEvent.create({
            data: {
              actorType: 'user',
              actorId: input.actorId,
              action: 'app.spec_saved',
              subjectType: 'application',
              subjectId: app.id,
              correlationId: input.correlationId,
              data: { environment: input.environment, revision, server: input.serverName },
            },
          });
          return { status: 'saved' as const, revision };
        });
      } catch (error) {
        const conflict = conflictOf(error);
        if (conflict) return { status: conflict };
        throw error;
      }
    },

    async servers() {
      const rows = await prisma.server.findMany({
        where: { status: { not: 'deleted' } },
        orderBy: { name: 'asc' },
        select: { name: true, placement: true, instanceType: true, status: true },
      });
      const counts = await prisma.environment.groupBy({ by: ['serverId'], _count: { _all: true } });
      const ids = await prisma.server.findMany({ select: { id: true, name: true } });
      const perName = new Map(ids.map((i) => [i.id, i.name]));
      const used = new Map<string, number>();
      for (const c of counts) {
        const n = perName.get(c.serverId);
        if (n) used.set(n, (used.get(n) ?? 0) + c._count._all);
      }
      return rows.map((r) => serverSummary.parse({ ...r, environments: used.get(r.name) ?? 0 }));
    },

    async latest(appName, environmentName) {
      const row = await prisma.specRevision.findFirst({
        where: { environment: { name: environmentName, application: { name: appName } } },
        orderBy: { revision: 'desc' },
        select: { revision: true, spec: true },
      });
      return row ? { revision: row.revision, spec: environmentSpec.parse(row.spec) } : null;
    },
  };
}
