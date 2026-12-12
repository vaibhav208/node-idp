import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** 32 random bytes, base64url: what session tokens, OAuth state and PKCE verifiers look like. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** PKCE S256: base64url(SHA-256(verifier)). */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Keys derived from SESSION_SECRET, one per purpose, so the cookie-signing key
 * and the session-hash key are never the same bytes.
 */
export function deriveKeys(sessionSecret: string): { cookieSigning: string; sessionHash: Buffer } {
  const derive = (purpose: string) => createHmac('sha256', sessionSecret).update(purpose).digest();
  return {
    cookieSigning: derive('idp/cookie-signing/v1').toString('base64url'),
    sessionHash: derive('idp/session-hash/v1'),
  };
}

/** What the database stores for a session token: HMAC-SHA256, 32 bytes. */
export function hashToken(key: Buffer, token: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(createHmac('sha256', key).update(token).digest());
}
