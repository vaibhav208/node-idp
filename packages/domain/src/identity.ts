/**
 * Port: sign-in through an external identity provider (GitHub OAuth).
 *
 * The provider keeps the upstream access token to itself: `authenticate`
 * exchanges the code, reads the identity and org membership, and revokes the
 * token before returning. Callers never see a GitHub token.
 */
export interface IdentityProvider {
  /** Where to send the browser to sign in. */
  authorizeUrl(request: AuthorizeRequest): string;
  /** Finish sign-in after the provider redirects back with `code`. */
  authenticate(request: AuthenticateRequest): Promise<AuthenticatedIdentity>;
}

export interface AuthorizeRequest {
  /** Random, single-use; checked on the way back (CSRF). */
  readonly state: string;
  /** PKCE: base64url(SHA-256(code verifier)). */
  readonly codeChallenge: string;
  readonly redirectUri: string;
}

export interface AuthenticateRequest {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  /** The org whose membership is checked. */
  readonly org: string;
}

export interface ExternalIdentity {
  /** Stable numeric account ID (logins can be renamed). */
  readonly id: number;
  readonly login: string;
  readonly name: string | null;
}

/** Membership of the platform's org, as the provider reports it. */
export type OrgMembership =
  | { readonly status: 'member'; readonly orgRole: 'admin' | 'member' }
  /** Not a member, or an invitation not yet accepted. */
  | { readonly status: 'not_member' }
  /** The org's third-party access policy hides membership from this OAuth app. */
  | { readonly status: 'restricted' };

export interface AuthenticatedIdentity {
  readonly identity: ExternalIdentity;
  readonly membership: OrgMembership;
  /** False if revoking the upstream token failed (it still expires on its own). */
  readonly tokenRevoked: boolean;
}

/** Why `authenticate` failed. Messages never include tokens, codes or secrets. */
export type IdentityErrorReason =
  | 'invalid_grant' // the code is wrong, used or expired, or PKCE didn't match
  | 'upstream'; // the provider failed, timed out or answered unexpectedly

export class IdentityProviderError extends Error {
  readonly reason: IdentityErrorReason;

  constructor(reason: IdentityErrorReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'IdentityProviderError';
    this.reason = reason;
  }
}
