import type { PrismaClient } from '@idp/db';
import type { OperateStore } from './store.ts';

export function createPrismaOperateStore(prisma: PrismaClient): OperateStore {
  return {
    async load(appName, environmentName) {
      const env = await prisma.environment.findFirst({
        where: { name: environmentName, application: { name: appName } },
        select: { serverId: true, url: true },
      });
      if (!env) return null;
      const server = await prisma.server.findUnique({
        where: { id: env.serverId },
        select: { name: true, status: true },
      });
      if (!server || server.status === 'deleted') return null;
      return { server: { name: server.name, status: server.status }, url: env.url };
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
          data: {
            environment: event.environment,
            toSha: event.toSha,
            ...(event.error ? { error: event.error } : {}),
          },
        },
      });
    },
  };
}
