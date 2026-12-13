import { environmentSpec } from '@idp/contracts';
import type { PrismaClient } from '@idp/db';
import type { DeletionStore } from './store.ts';

export function createPrismaDeletionStore(prisma: PrismaClient): DeletionStore {
  return {
    async load(appName) {
      const app = await prisma.application.findUnique({
        where: { name: appName },
        select: {
          id: true,
          name: true,
          createdAt: true,
          repository: true,
          environments: {
            orderBy: { name: 'asc' },
            select: {
              name: true,
              port: true,
              memoryMb: true,
              deployPath: true,
              serverId: true,
              specRevisions: {
                orderBy: { revision: 'asc' },
                select: { revision: true, createdAt: true, spec: true },
              },
            },
          },
        },
      });
      if (!app?.repository) return null;
      const servers = await prisma.server.findMany({
        where: { id: { in: app.environments.map((e) => e.serverId) } },
        select: { id: true, name: true, placement: true, status: true },
      });
      const byId = new Map(servers.map((s) => [s.id, s]));
      const repo = app.repository;
      return {
        app: { id: app.id, name: app.name, createdAt: app.createdAt },
        repository: {
          owner: repo.githubOwner,
          ownerId: Number(repo.githubOwnerId),
          name: repo.githubRepo,
          id: Number(repo.githubRepoId),
          defaultBranch: repo.defaultBranch,
        },
        environments: app.environments.map((e) => {
          const s = byId.get(e.serverId);
          return {
            name: e.name,
            port: e.port,
            memoryMb: e.memoryMb,
            deployPath: e.deployPath,
            server: s
              ? {
                  name: s.name,
                  placement:
                    s.placement === 'public_ip' ? ('public_ip' as const) : ('private_alb' as const),
                  status: s.status,
                }
              : null,
            revisions: e.specRevisions.map((r) => ({
              revision: r.revision,
              createdAt: r.createdAt,
              spec: environmentSpec.parse(r.spec),
            })),
          };
        }),
      };
    },

    async record(event) {
      const app = await prisma.application.findUnique({
        where: { name: event.app },
        select: { id: true },
      });
      await prisma.auditEvent.create({
        data: {
          actorType: 'user',
          actorId: event.actorId,
          action: event.action,
          subjectType: 'application',
          subjectId: app?.id ?? null,
          correlationId: event.correlationId,
          data: event.error ? { error: event.error } : {},
        },
      });
    },

    async remove(input) {
      await prisma.$transaction(async (tx) => {
        const app = await tx.application.findUnique({
          where: { name: input.app },
          select: { id: true },
        });
        // Repository, environments and spec revisions go with it (ON DELETE CASCADE).
        await tx.application.deleteMany({ where: { name: input.app } });
        await tx.auditEvent.create({
          data: {
            actorType: 'user',
            actorId: input.actorId,
            action: 'app.deleted',
            subjectType: 'application',
            subjectId: app?.id ?? null,
            correlationId: input.correlationId,
            data: { app: input.app, backup: input.backup },
          },
        });
      });
    },
  };
}
