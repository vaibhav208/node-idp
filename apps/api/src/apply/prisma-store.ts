import { environmentSpec } from '@idp/contracts';
import type { PrismaClient } from '@idp/db';
import type { ApplyStore } from './store.ts';

export function createPrismaApplyStore(prisma: PrismaClient): ApplyStore {
  return {
    async load(appName, environmentName) {
      const app = await prisma.application.findUnique({
        where: { name: appName },
        select: {
          id: true,
          name: true,
          repository: true,
          environments: {
            select: {
              name: true,
              serverId: true,
              specRevisions: { orderBy: { revision: 'desc' }, take: 1, select: { spec: true } },
            },
          },
        },
      });
      if (!app?.repository) return null;
      const specs = app.environments.flatMap((e) => {
        const row = e.specRevisions[0];
        return row
          ? [{ name: e.name, serverId: e.serverId, spec: environmentSpec.parse(row.spec) }]
          : [];
      });
      const current = specs.find((e) => e.name === environmentName);
      if (!current) return null;
      const server = await prisma.server.findUnique({
        where: { id: current.serverId },
        select: { name: true, placement: true, status: true },
      });
      if (!server || server.status === 'deleted') return null;

      // ALB rule priorities must be unique across apps: rank by creation order.
      const all = await prisma.application.findMany({
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      const repo = app.repository;
      return {
        app: { name: app.name, rank: all.findIndex((a) => a.id === app.id) },
        repository: {
          owner: repo.githubOwner,
          ownerId: Number(repo.githubOwnerId),
          name: repo.githubRepo,
          id: Number(repo.githubRepoId),
          defaultBranch: repo.defaultBranch,
        },
        environment: environmentName,
        spec: current.spec,
        server: {
          name: server.name,
          placement: server.placement === 'public_ip' ? 'public_ip' : 'private_alb',
          status: server.status,
        },
        environments: specs.map((e) => ({ name: e.name, spec: e.spec })),
      };
    },

    async setUrl(app, environment, url) {
      await prisma.environment.updateMany({
        where: { name: environment, application: { name: app } },
        data: { url },
      });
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
          data: { environment: event.environment, ...(event.error ? { error: event.error } : {}) },
        },
      });
    },
  };
}
