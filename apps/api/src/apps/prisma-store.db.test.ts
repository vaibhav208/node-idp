// The Prisma AppStore against a real, freshly migrated database (pnpm test:db).
import { randomUUID } from 'node:crypto';
import { createPrismaClient } from '@idp/db';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createPrismaAppStore } from './prisma-store.ts';
import type { NewApp } from './store.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const prisma = createPrismaClient(inject('databaseUrl'));
const store = createPrismaAppStore(prisma);
afterAll(async () => {
  await prisma.$disconnect();
});

let nextRepoId = 9_000_000;
const app = (name: string): NewApp => ({
  actorId: randomUUID(),
  name,
  correlationId: 'req-1',
  repository: {
    id: ++nextRepoId,
    owner: 'node-idp-apps',
    ownerId: 368165780,
    name,
    defaultBranch: 'main',
  },
});

describe('createPrismaAppStore', () => {
  it('stores the app, its repository and an audit event together', async () => {
    const input = app('store-one');
    expect(await store.exists('store-one')).toBe(false);

    const created = await store.create(input);
    if (created === 'exists') throw new Error('unexpected');
    expect(await store.exists('store-one')).toBe(true);

    const repo = await prisma.repository.findUniqueOrThrow({
      where: { applicationId: created.id },
    });
    expect(repo).toMatchObject({
      githubOwner: 'node-idp-apps',
      githubRepo: 'store-one',
      defaultBranch: 'main',
    });
    expect(repo.githubRepoId).toBe(BigInt(input.repository.id));
    expect(repo.githubOwnerId).toBe(368165780n);

    const audit = await prisma.auditEvent.findMany({ where: { subjectId: created.id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'app.created',
      actorId: input.actorId,
      correlationId: 'req-1',
    });
  });

  it('reports a taken name instead of throwing, and leaves nothing half-written', async () => {
    await store.create(app('store-two'));
    const again = app('store-two');
    expect(await store.create(again)).toBe('exists');
    expect(
      await prisma.repository.count({ where: { githubRepoId: BigInt(again.repository.id) } }),
    ).toBe(0);
  });

  it('does not swallow other database errors (the name CHECK)', async () => {
    await expect(store.create(app('Bad_Name'))).rejects.toThrow();
  });

  it('lists apps newest first with their environments', async () => {
    await store.create(app('list-older'));
    await store.create(app('list-newer'));
    const names = (await store.list()).map((a) => a.name);
    expect(names.indexOf('list-newer')).toBeLessThan(names.indexOf('list-older'));
    const found = (await store.list()).find((a) => a.name === 'list-newer');
    expect(found).toMatchObject({
      githubOwner: 'node-idp-apps',
      githubRepo: 'list-newer',
      environments: [],
    });
  });
});
