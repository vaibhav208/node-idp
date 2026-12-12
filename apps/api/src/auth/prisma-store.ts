import { role as roleSchema } from '@idp/contracts';
import type { PrismaClient } from '@idp/db';
import type { AuditEntry, AuthStore, StoredUser } from './store.ts';

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

interface UserRow {
  id: string;
  githubLogin: string;
  name: string | null;
  role: string;
  createdAt: Date;
}

/** The CHECK constraint allows only known roles; parsing keeps the type honest. */
function toUser(row: UserRow): StoredUser {
  return {
    id: row.id,
    githubLogin: row.githubLogin,
    name: row.name,
    role: roleSchema.parse(row.role),
    createdAt: row.createdAt,
  };
}

const userFields = {
  id: true,
  githubLogin: true,
  name: true,
  role: true,
  createdAt: true,
} as const;

async function writeAudit(db: Tx | PrismaClient, entry: AuditEntry): Promise<void> {
  await db.auditEvent.create({
    data: {
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      action: entry.action,
      subjectType: entry.subjectType ?? null,
      subjectId: entry.subjectId ?? null,
      correlationId: entry.correlationId ?? null,
      data: entry.data ?? {},
    },
  });
}

export function createPrismaAuthStore(prisma: PrismaClient): AuthStore {
  return {
    signIn({ identity, initialRole, tokenHash, expiresAt, correlationId }) {
      return prisma.$transaction(async (tx) => {
        const githubId = BigInt(identity.id);
        const existing = await tx.user.findUnique({ where: { githubId }, select: { id: true } });
        const row = existing
          ? await tx.user.update({
              where: { githubId },
              data: { githubLogin: identity.login, name: identity.name },
              select: userFields,
            })
          : await tx.user.create({
              data: {
                githubId,
                githubLogin: identity.login,
                name: identity.name,
                role: initialRole,
              },
              select: userFields,
            });
        await tx.session.create({ data: { tokenHash, userId: row.id, expiresAt } });
        await writeAudit(tx, {
          actorType: 'user',
          actorId: row.id,
          action: 'user.signed_in',
          subjectType: 'user',
          subjectId: row.id,
          correlationId,
          data: { githubLogin: row.githubLogin, newUser: !existing, role: row.role },
        });
        return toUser(row);
      });
    },

    async findSessionUser(tokenHash, now) {
      const session = await prisma.session.findUnique({
        where: { tokenHash },
        select: { id: true, expiresAt: true, user: { select: userFields } },
      });
      if (!session) return null;
      if (session.expiresAt <= now) {
        await prisma.session.deleteMany({ where: { id: session.id } });
        return null;
      }
      return toUser(session.user);
    },

    async signOut(tokenHash, correlationId) {
      await prisma.$transaction(async (tx) => {
        const session = await tx.session.findUnique({
          where: { tokenHash },
          select: { id: true, userId: true },
        });
        if (!session) return;
        await tx.session.delete({ where: { id: session.id } });
        await writeAudit(tx, {
          actorType: 'user',
          actorId: session.userId,
          action: 'user.signed_out',
          subjectType: 'user',
          subjectId: session.userId,
          correlationId,
        });
      });
    },

    async listUsers() {
      const rows = await prisma.user.findMany({
        select: userFields,
        orderBy: { createdAt: 'asc' },
      });
      return rows.map(toUser);
    },

    changeRole({ actorId, userId, role, correlationId }) {
      return prisma.$transaction(async (tx) => {
        const before = await tx.user.findUnique({ where: { id: userId }, select: { role: true } });
        if (!before) return null;
        const row = await tx.user.update({
          where: { id: userId },
          data: { role },
          select: userFields,
        });
        await writeAudit(tx, {
          actorType: 'user',
          actorId,
          action: 'user.role_changed',
          subjectType: 'user',
          subjectId: userId,
          correlationId,
          data: { from: before.role, to: role },
        });
        return toUser(row);
      });
    },

    audit(entry) {
      return writeAudit(prisma, entry);
    },
  };
}
