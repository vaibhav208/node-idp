import type { Role } from '@idp/contracts';
import type { ExternalIdentity } from '@idp/domain';

export interface StoredUser {
  readonly id: string;
  readonly githubLogin: string;
  readonly name: string | null;
  readonly role: Role;
  readonly createdAt: Date;
}

export interface AuditEntry {
  readonly actorType: 'user' | 'system' | 'github';
  readonly actorId?: string | null;
  /** Dotted lowercase, e.g. "user.signed_in" (CHECK in the database). */
  readonly action: string;
  readonly subjectType?: string;
  readonly subjectId?: string;
  readonly correlationId?: string;
  readonly data?: Readonly<Record<string, string | number | boolean | null>>;
}

/** Persistence for users, sessions and their audit events. */
export interface AuthStore {
  /**
   * One transaction: find or create the user by GitHub ID (new users get
   * `initialRole`; existing users keep theirs but get their current login and
   * name), create the session, and record `user.signed_in`.
   */
  signIn(input: {
    identity: ExternalIdentity;
    initialRole: Role;
    tokenHash: Uint8Array<ArrayBuffer>;
    expiresAt: Date;
    correlationId: string;
  }): Promise<StoredUser>;
  /** The user behind a live session, with their current role; null if unknown or expired. */
  findSessionUser(tokenHash: Uint8Array<ArrayBuffer>, now: Date): Promise<StoredUser | null>;
  /** Delete the session and record `user.signed_out` (if it existed). */
  signOut(tokenHash: Uint8Array<ArrayBuffer>, correlationId: string): Promise<void>;
  listUsers(): Promise<StoredUser[]>;
  /** One transaction: change the role and record `user.role_changed`; null if no such user. */
  changeRole(input: {
    actorId: string;
    userId: string;
    role: Role;
    correlationId: string;
  }): Promise<StoredUser | null>;
  audit(entry: AuditEntry): Promise<void>;
}
