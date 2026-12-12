// The Prisma AuthStore against a real, freshly migrated database (pnpm test:db).
import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@idp/db';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createPrismaAuthStore } from './prisma-store.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const prisma = createPrismaClient(inject('databaseUrl'));
const store = createPrismaAuthStore(prisma);
afterAll(async () => {
  await prisma.$disconnect();
});

let nextId = 7_000_000;
const hash = () => new Uint8Array(randomBytes(32));
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000);

async function signIn(
  overrides: { id?: number; login?: string; initialRole?: 'admin' | 'viewer' } = {},
) {
  const id = overrides.id ?? ++nextId;
  const tokenHash = hash();
  const user = await store.signIn({
    identity: { id, login: overrides.login ?? `user-${String(id)}`, name: null },
    initialRole: overrides.initialRole ?? 'viewer',
    tokenHash,
    expiresAt: inHours(8),
    correlationId: `req-${String(id)}`,
  });
  return { user, tokenHash, githubId: id };
}

const auditFor = (subjectId: string) =>
  prisma.auditEvent.findMany({ where: { subjectId }, orderBy: { occurredAt: 'asc' } });

describe('Prisma AuthStore', () => {
  it('creates a user with the initial role, a session and an audit event in one go', async () => {
    const { user, tokenHash } = await signIn({ initialRole: 'admin' });

    expect(user.role).toBe('admin');
    await expect(store.findSessionUser(tokenHash, new Date())).resolves.toMatchObject({
      id: user.id,
      role: 'admin',
    });
    const events = await auditFor(user.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorType: 'user',
      actorId: user.id,
      action: 'user.signed_in',
      correlationId: expect.stringMatching(/^req-/) as unknown,
      data: { githubLogin: user.githubLogin, newUser: true, role: 'admin' },
    });
  });

  it('keeps the role of an existing user and updates a renamed login', async () => {
    const first = await signIn({ initialRole: 'viewer' });
    const second = await signIn({
      id: first.githubId,
      login: 'renamed-login',
      initialRole: 'admin',
    });

    expect(second.user).toMatchObject({
      id: first.user.id,
      githubLogin: 'renamed-login',
      role: 'viewer',
    });
    // Both sessions are valid: one per browser.
    await expect(store.findSessionUser(first.tokenHash, new Date())).resolves.not.toBeNull();
    await expect(store.findSessionUser(second.tokenHash, new Date())).resolves.not.toBeNull();
    expect((await auditFor(first.user.id)).at(-1)?.data).toMatchObject({ newUser: false });
  });

  it('rolls everything back if the session cannot be stored', async () => {
    const githubId = ++nextId;
    await expect(
      store.signIn({
        identity: { id: githubId, login: `user-${String(githubId)}`, name: null },
        initialRole: 'viewer',
        tokenHash: new Uint8Array(16), // violates the 32-byte CHECK
        expiresAt: inHours(8),
        correlationId: 'req-rollback',
      }),
    ).rejects.toThrow();
    await expect(
      prisma.user.findUnique({ where: { githubId: BigInt(githubId) } }),
    ).resolves.toBeNull();
    await expect(
      prisma.auditEvent.count({ where: { correlationId: 'req-rollback' } }),
    ).resolves.toBe(0);
  });

  it('returns null for an unknown session, and deletes an expired one', async () => {
    await expect(store.findSessionUser(hash(), new Date())).resolves.toBeNull();

    const { tokenHash } = await signIn();
    await expect(store.findSessionUser(tokenHash, inHours(9))).resolves.toBeNull();
    await expect(prisma.session.count({ where: { tokenHash } })).resolves.toBe(0);
  });

  it('signs out: deletes the session and records it; unknown sessions are a no-op', async () => {
    const { user, tokenHash } = await signIn();
    await store.signOut(tokenHash, 'req-out');
    await expect(store.findSessionUser(tokenHash, new Date())).resolves.toBeNull();
    expect((await auditFor(user.id)).map((e) => e.action)).toEqual([
      'user.signed_in',
      'user.signed_out',
    ]);

    await expect(store.signOut(hash(), 'req-none')).resolves.toBeUndefined();
    await expect(prisma.auditEvent.count({ where: { correlationId: 'req-none' } })).resolves.toBe(
      0,
    );
  });

  it('changes a role with an audit event; the live session sees it', async () => {
    const admin = await signIn({ initialRole: 'admin' });
    const target = await signIn();

    const updated = await store.changeRole({
      actorId: admin.user.id,
      userId: target.user.id,
      role: 'developer',
      correlationId: 'req-role',
    });
    expect(updated?.role).toBe('developer');
    await expect(store.findSessionUser(target.tokenHash, new Date())).resolves.toMatchObject({
      role: 'developer',
    });
    expect((await auditFor(target.user.id)).at(-1)).toMatchObject({
      action: 'user.role_changed',
      actorId: admin.user.id,
      data: { from: 'viewer', to: 'developer' },
    });

    await expect(
      store.changeRole({
        actorId: admin.user.id,
        userId: '01937a4e-1234-7000-8000-000000000001',
        role: 'admin',
        correlationId: 'req-missing',
      }),
    ).resolves.toBeNull();
  });

  it('lists users oldest first and records a denied sign-in without a user', async () => {
    const users = await store.listUsers();
    const times = users.map((u) => u.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));

    await store.audit({
      actorType: 'github',
      action: 'user.sign_in_denied',
      correlationId: 'req-denied',
      data: { githubId: 1, githubLogin: 'stranger', reason: 'not_member' },
    });
    await expect(
      prisma.auditEvent.findFirst({ where: { correlationId: 'req-denied' } }),
    ).resolves.toMatchObject({ actorId: null, subjectId: null, data: { reason: 'not_member' } });
  });
});
