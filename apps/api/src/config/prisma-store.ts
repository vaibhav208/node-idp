import type { PrismaClient } from '@idp/db';
import type { ConfigStore } from './store.ts';

export function createPrismaConfigStore(prisma: PrismaClient): ConfigStore {
  return {
    async repoOf(app) {
      const row = await prisma.repository.findFirst({
        where: { application: { name: app } },
        select: { githubRepo: true },
      });
      return row?.githubRepo ?? null;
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
          data: event.data,
        },
      });
    },
  };
}
