import type { CookieSerializeOptions } from '@fastify/cookie';
import {
  meResponse,
  roleAtLeast,
  updateUserRequest,
  userIdParams,
  userListResponse,
  user as userSchema,
} from '@idp/contracts';
import type { LoginError, Role } from '@idp/contracts';
import { IdentityProviderError } from '@idp/domain';
import type { IdentityProvider } from '@idp/domain';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preHandlerAsyncHookHandler,
} from 'fastify';
import { z } from 'zod';
import { HttpError } from '../errors.ts';
import type { ZodTypeProvider } from '../zod.ts';
import type { AuthStore, StoredUser } from './store.ts';
import {
  deriveKeys,
  hashToken,
  newToken,
  pkceChallenge,
  safeEqual,
  TOKEN_PATTERN,
} from './tokens.ts';

export interface AuthOptions {
  readonly provider: IdentityProvider;
  readonly store: AuthStore;
  readonly sessionSecret: string;
  readonly sessionTtlHours: number;
  /** The address users open (the web app), e.g. http://127.0.0.1:5173. */
  readonly publicUrl: string;
  /** Registered with the OAuth app; reaches this API's /auth/github/callback. */
  readonly callbackUrl: string;
  /** Only members of this GitHub org may sign in. */
  readonly org: string;
  /** Injected in tests. */
  readonly now?: () => Date;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `requireRole` (or `optionalUser`) on routes that use it. */
    user: StoredUser | null;
  }
}

const STATE_TTL_SECONDS = 600;
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const callbackQuery = z.object({
  code: z.string().max(512).optional(),
  state: z.string().max(512).optional(),
  error: z.string().max(128).optional(),
});

/** The user `requireRole` attached; a route without that guard is a programming error. */
function signedIn(request: FastifyRequest): StoredUser {
  if (!request.user) throw new Error('route is missing a requireRole preHandler');
  return request.user;
}

export function toApiUser(user: StoredUser): z.input<typeof userSchema> {
  return { id: user.id, githubLogin: user.githubLogin, name: user.name, role: user.role };
}

/**
 * Sign-in with GitHub, browser sessions, and role checks.
 *
 * - `/auth/github/login` → GitHub (state + PKCE in a short-lived signed cookie)
 *   → `/auth/github/callback` → session cookie → redirect to the web app.
 * - The session cookie holds a random token; the database holds only its HMAC.
 * - `requireRole(role)` guards a route: 401 without a session, 403 below the role.
 * - Cross-site requests that change state are refused (Origin check).
 */
export function createAuth(options: AuthOptions) {
  const now = options.now ?? (() => new Date());
  const keys = deriveKeys(options.sessionSecret);
  const publicOrigin = new URL(options.publicUrl).origin;
  const secure = publicOrigin.startsWith('https:');
  // __Host- cookies must be Secure, Path=/ and host-only: they can't be set by a subdomain.
  const SESSION_COOKIE = secure ? '__Host-idp_session' : 'idp_session';
  const STATE_COOKIE = secure ? '__Host-idp_oauth' : 'idp_oauth';
  const baseCookie: CookieSerializeOptions = { path: '/', httpOnly: true, sameSite: 'lax', secure };

  const loginRedirect = (error: LoginError) =>
    `${options.publicUrl}/login?error=${encodeURIComponent(error)}`;

  async function currentUser(request: FastifyRequest): Promise<StoredUser | null> {
    const token = request.cookies[SESSION_COOKIE];
    if (token === undefined || !TOKEN_PATTERN.test(token)) return null;
    return options.store.findSessionUser(hashToken(keys.sessionHash, token), now());
  }

  /** preHandler: 401 without a live session, 403 if the role is below `role`. */
  function requireRole(role: Role): preHandlerAsyncHookHandler {
    return async (request) => {
      const user = await currentUser(request);
      if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Sign in required');
      if (!roleAtLeast(user.role, role)) {
        request.log.info({ userId: user.id, role: user.role, required: role }, 'forbidden');
        throw new HttpError(403, 'FORBIDDEN', `Requires the ${role} role`);
      }
      request.user = user;
    };
  }

  /** onRequest: state-changing requests must come from the web app's own origin. */
  function sameOriginOnly(
    request: FastifyRequest,
    _reply: FastifyReply,
    done: (error?: Error) => void,
  ): void {
    const origin = request.headers.origin;
    // Browsers send Origin on every POST/PUT/PATCH/DELETE. Without a cookie a
    // request carries no session, so there is nothing to forge.
    const ok =
      !UNSAFE_METHODS.has(request.method) ||
      (origin === undefined ? request.headers.cookie === undefined : origin === publicOrigin);
    if (ok) {
      done();
      return;
    }
    request.log.warn({ method: request.method, url: request.url }, 'cross-site request refused');
    done(new HttpError(403, 'FORBIDDEN', 'Cross-site request refused'));
  }

  /** Routes under /auth and /users. Cookie parsing and the Origin check are root hooks (see app.ts). */
  function plugin(app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void {
    const api = app.withTypeProvider<ZodTypeProvider>();
    // Nothing here may be cached by the browser or a proxy.
    api.addHook('onSend', async (_request, reply) => {
      void reply.header('cache-control', 'no-store');
    });

    api.get('/auth/github/login', async (_request, reply) => {
      const state = newToken();
      const verifier = newToken();
      void reply.setCookie(STATE_COOKIE, `${state}.${verifier}`, {
        ...baseCookie,
        signed: true,
        maxAge: STATE_TTL_SECONDS,
      });
      const url = options.provider.authorizeUrl({
        state,
        codeChallenge: pkceChallenge(verifier),
        redirectUri: options.callbackUrl,
      });
      return reply.redirect(url, 302);
    });

    api.get(
      '/auth/github/callback',
      { schema: { querystring: callbackQuery } },
      async (request, reply) => {
        // The state cookie is single-use: cleared whatever happens next.
        const raw = request.cookies[STATE_COOKIE];
        void reply.clearCookie(STATE_COOKIE, baseCookie);
        const fail = (error: LoginError) => reply.redirect(loginRedirect(error), 302);

        const { code, state, error } = request.query;
        if (error !== undefined) {
          request.log.info(
            { reason: error === 'access_denied' ? error : 'other' },
            'sign-in cancelled',
          );
          return fail(error === 'access_denied' ? 'denied' : 'failed');
        }

        const unsigned = raw === undefined ? null : request.unsignCookie(raw);
        const [expectedState, verifier] = unsigned?.valid ? unsigned.value.split('.') : [];
        if (
          expectedState === undefined ||
          verifier === undefined ||
          state === undefined ||
          !safeEqual(state, expectedState)
        ) {
          request.log.warn({ hasCookie: raw !== undefined }, 'sign-in state missing or mismatched');
          return fail('expired');
        }
        if (code === undefined) return fail('failed');

        let result;
        try {
          result = await options.provider.authenticate({
            code,
            codeVerifier: verifier,
            redirectUri: options.callbackUrl,
            org: options.org,
          });
        } catch (err) {
          if (!(err instanceof IdentityProviderError)) throw err;
          request.log.warn({ reason: err.reason, detail: err.message }, 'sign-in failed at GitHub');
          return fail(err.reason === 'invalid_grant' ? 'expired' : 'failed');
        }

        const { identity, membership, tokenRevoked } = result;
        if (!tokenRevoked)
          request.log.warn('GitHub token revocation failed (it expires on its own)');

        if (membership.status !== 'member') {
          const reason = membership.status === 'restricted' ? 'org_restricted' : 'not_member';
          await options.store.audit({
            actorType: 'github',
            action: 'user.sign_in_denied',
            correlationId: request.id,
            data: { githubId: identity.id, githubLogin: identity.login, reason },
          });
          request.log.info({ githubLogin: identity.login, reason }, 'sign-in denied');
          return fail(reason);
        }

        const token = newToken();
        const ttlSeconds = options.sessionTtlHours * 3600;
        const user = await options.store.signIn({
          identity,
          // Org owners start as admin; everyone else gets the least privilege.
          initialRole: membership.orgRole === 'admin' ? 'admin' : 'viewer',
          tokenHash: hashToken(keys.sessionHash, token),
          expiresAt: new Date(now().getTime() + ttlSeconds * 1000),
          correlationId: request.id,
        });
        request.log.info({ userId: user.id, role: user.role }, 'signed in');
        void reply.setCookie(SESSION_COOKIE, token, { ...baseCookie, maxAge: ttlSeconds });
        return reply.redirect(`${options.publicUrl}/`, 302);
      },
    );

    api.get(
      '/auth/me',
      { schema: { response: { 200: meResponse } }, preHandler: requireRole('viewer') },
      (request) => ({ user: toApiUser(signedIn(request)) }),
    );

    api.post('/auth/logout', async (request, reply) => {
      const token = request.cookies[SESSION_COOKIE];
      if (token !== undefined && TOKEN_PATTERN.test(token)) {
        await options.store.signOut(hashToken(keys.sessionHash, token), request.id);
      }
      void reply.clearCookie(SESSION_COOKIE, baseCookie);
      return reply.code(204).send();
    });

    api.get(
      '/users',
      { schema: { response: { 200: userListResponse } }, preHandler: requireRole('admin') },
      async () => ({
        users: (await options.store.listUsers()).map((u) => ({
          ...toApiUser(u),
          createdAt: u.createdAt.toISOString(),
        })),
      }),
    );

    api.patch(
      '/users/:id',
      {
        schema: { params: userIdParams, body: updateUserRequest, response: { 200: userSchema } },
        preHandler: requireRole('admin'),
      },
      async (request) => {
        const actor = signedIn(request);
        // Nobody changes their own role, so the last admin can't lock everyone out.
        if (request.params.id === actor.id) {
          throw new HttpError(409, 'CONFLICT', "You can't change your own role");
        }
        const updated = await options.store.changeRole({
          actorId: actor.id,
          userId: request.params.id,
          role: request.body.role,
          correlationId: request.id,
        });
        if (!updated) throw new HttpError(404, 'NOT_FOUND', 'User not found');
        request.log.info({ userId: updated.id, role: updated.role }, 'role changed');
        return toApiUser(updated);
      },
    );
    done();
  }

  return { plugin, requireRole, sameOriginOnly, cookieSecret: keys.cookieSigning };
}
