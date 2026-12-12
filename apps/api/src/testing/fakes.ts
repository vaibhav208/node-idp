// Test doubles for the auth routes: an in-memory AuthStore with the same
// rules as the Prisma one, and a scriptable IdentityProvider.
import { randomUUID } from 'node:crypto';
import type { AuthenticatedIdentity, AuthenticateRequest, IdentityProvider } from '@idp/domain';
import type { AuditEntry, AuthStore, StoredUser } from '../auth/store.ts';

interface MemoryUser extends StoredUser {
  githubId: number;
}

export function createMemoryStore() {
  const users: MemoryUser[] = [];
  const sessions = new Map<string, { userId: string; expiresAt: Date }>();
  const audit: AuditEntry[] = [];
  const key = (hash: Uint8Array) => Buffer.from(hash).toString('hex');
  const strip = (u: MemoryUser): StoredUser => ({
    id: u.id,
    githubLogin: u.githubLogin,
    name: u.name,
    role: u.role,
    createdAt: u.createdAt,
  });

  const store: AuthStore = {
    signIn({ identity, initialRole, tokenHash, expiresAt, correlationId }) {
      let user = users.find((u) => u.githubId === identity.id);
      const newUser = !user;
      if (user) {
        user = Object.assign(user, { githubLogin: identity.login, name: identity.name });
      } else {
        user = {
          id: randomUUID(),
          githubId: identity.id,
          githubLogin: identity.login,
          name: identity.name,
          role: initialRole,
          createdAt: new Date(),
        };
        users.push(user);
      }
      sessions.set(key(tokenHash), { userId: user.id, expiresAt });
      audit.push({
        actorType: 'user',
        actorId: user.id,
        action: 'user.signed_in',
        subjectType: 'user',
        subjectId: user.id,
        correlationId,
        data: { githubLogin: user.githubLogin, newUser, role: user.role },
      });
      return Promise.resolve(strip(user));
    },
    findSessionUser(tokenHash, now) {
      const session = sessions.get(key(tokenHash));
      if (!session) return Promise.resolve(null);
      if (session.expiresAt <= now) {
        sessions.delete(key(tokenHash));
        return Promise.resolve(null);
      }
      const user = users.find((u) => u.id === session.userId);
      return Promise.resolve(user ? strip(user) : null);
    },
    signOut(tokenHash, correlationId) {
      const session = sessions.get(key(tokenHash));
      if (session) {
        sessions.delete(key(tokenHash));
        audit.push({
          actorType: 'user',
          actorId: session.userId,
          action: 'user.signed_out',
          subjectType: 'user',
          subjectId: session.userId,
          correlationId,
        });
      }
      return Promise.resolve();
    },
    listUsers: () => Promise.resolve(users.map(strip)),
    changeRole({ actorId, userId, role, correlationId }) {
      const user = users.find((u) => u.id === userId);
      if (!user) return Promise.resolve(null);
      const from = user.role;
      Object.assign(user, { role });
      audit.push({
        actorType: 'user',
        actorId,
        action: 'user.role_changed',
        subjectType: 'user',
        subjectId: userId,
        correlationId,
        data: { from, to: role },
      });
      return Promise.resolve(strip(user));
    },
    audit(entry) {
      audit.push(entry);
      return Promise.resolve();
    },
  };
  return { store, users, sessions, audit };
}

/** A provider whose `authenticate` answer each test sets; records what it was asked. */
export function createFakeProvider() {
  const calls: AuthenticateRequest[] = [];
  let next: () => Promise<AuthenticatedIdentity> = () =>
    Promise.resolve({
      identity: { id: 1, login: 'owner', name: 'Org Owner' },
      membership: { status: 'member', orgRole: 'admin' },
      tokenRevoked: true,
    });

  const provider: IdentityProvider = {
    authorizeUrl: ({ state, codeChallenge, redirectUri }) =>
      `https://github.test/authorize?${new URLSearchParams({
        state,
        code_challenge: codeChallenge,
        redirect_uri: redirectUri,
      }).toString()}`,
    authenticate(request) {
      calls.push(request);
      return next();
    },
  };
  return {
    provider,
    calls,
    willReturn(answer: () => Promise<AuthenticatedIdentity>) {
      next = answer;
    },
  };
}
