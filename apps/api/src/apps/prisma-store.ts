import type { PrismaClient } from '@idp/db';
import type { AppStore } from './store.ts';

export function createPrismaAppStore(prisma: PrismaClient): AppStore {
  return {
    async exists(name) {
      return (await prisma.application.count({ where: { name } })) > 0;
    },
    async create(app) {
      try {
        return await prisma.$transaction(async (tx) => {
          const created = await tx.application.create({
            data: {
              name: app.name,
              createdBy: app.actorId,
              repository: {
                create: {
                  githubOwner: app.repository.owner,
                  githubOwnerId: app.repository.ownerId,
                  githubRepo: app.repository.name,
                  githubRepoId: app.repository.id,
                  defaultBranch: app.repository.defaultBranch,
                },
              },
            },
            select: { id: true },
          });
          await tx.auditEvent.create({
            data: {
              actorType: 'user',
              actorId: app.actorId,
              action: 'app.created',
              subjectType: 'application',
              subjectId: created.id,
              correlationId: app.correlationId,
              data: {
                name: app.name,
                repository: `${app.repository.owner}/${app.repository.name}`,
              },
            },
          });
          return { id: created.id };
        });
      } catch (error) {
        // P2002 = unique constraint: someone created the same name between exists() and now.
        if ((error as { code?: string }).code === 'P2002') return 'exists';
        throw error;
      }
    },
  };
}
