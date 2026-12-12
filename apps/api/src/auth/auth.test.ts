import { errorResponse, meResponse, userListResponse } from '@idp/contracts';
import { IdentityProviderError } from '@idp/domain';
import type { AuthenticatedIdentity, OrgMembership } from '@idp/domain';
import { createLogger } from '@idp/logger';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import type { App } from '../app.ts';
import { createFakeProvider, createMemoryStore } from '../testing/fakes.ts';
import { pkceChallenge } from './tokens.ts';

const PUBLIC_URL = 'http://127.0.0.1:5173';
const ORIGIN = { origin: PUBLIC_URL };

let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function setup(options: { publicUrl?: string; now?: () => Date } = {}) {
  const fake = createFakeProvider();
  const memory = createMemoryStore();
  const publicUrl = options.publicUrl ?? PUBLIC_URL;
  app = buildApp({
    logger: createLogger({ name: 'api', level: 'silent' }),
    version: '0.0.0',
    checkDatabase: () => Promise.resolve(),
    auth: {
      provider: fake.provider,
      store: memory.store,
      sessionSecret: 'x'.repeat(64),
      sessionTtlHours: 8,
      publicUrl,
      callbackUrl: `${publicUrl}/api/auth/github/callback`,
      org: 'node-idp-apps',
      ...(options.now ? { now: options.now } : {}),
    },
  });
  return { app, fake, ...memory };
}

type Setup = ReturnType<typeof setup>;

function answer(
  login: string,
  id: number,
  membership: OrgMembership = { status: 'member', orgRole: 'member' },
): () => Promise<AuthenticatedIdentity> {
  return () =>
    Promise.resolve({ identity: { id, login, name: null }, membership, tokenRevoked: true });
}

/** GET /auth/github/login and pull state + verifier out of the signed cookie. */
async function startLogin(ctx: Setup) {
  const res = await ctx.app.inject({ method: 'GET', url: '/auth/github/login' });
  const cookie = res.cookies.find((c) => c.name.endsWith('idp_oauth'));
  if (!cookie) throw new Error('no state cookie');
  const [state = '', verifier = ''] = cookie.value.split('.');
  return { res, cookie, state, verifier };
}

/** Full login; returns the callback response and the session cookie header. */
async function login(ctx: Setup, next?: () => Promise<AuthenticatedIdentity>) {
  if (next) ctx.fake.willReturn(next);
  const { cookie, state } = await startLogin(ctx);
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/auth/github/callback?code=the-code&state=${state}`,
    cookies: { [cookie.name]: cookie.value },
  });
  const session = res.cookies.find((c) => c.name.endsWith('idp_session') && c.value !== '');
  return { res, session, cookieHeader: session ? `${session.name}=${session.value}` : '' };
}

const me = (ctx: Setup, cookie: string) =>
  ctx.app.inject({ method: 'GET', url: '/auth/me', headers: { cookie } });

describe('GET /auth/github/login', () => {
  it('redirects to GitHub with state and a PKCE S256 challenge kept in a signed cookie', async () => {
    const ctx = setup();
    const { res, cookie, state, verifier } = await startLogin(ctx);

    expect(res.statusCode).toBe(302);
    const url = new URL(res.headers.location ?? '');
    expect(url.searchParams.get('state')).toBe(state);
    expect(url.searchParams.get('code_challenge')).toBe(pkceChallenge(verifier));
    expect(url.searchParams.get('redirect_uri')).toBe(`${PUBLIC_URL}/api/auth/github/callback`);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.toString()).not.toContain(verifier); // only the challenge leaves the server
    expect(cookie).toMatchObject({
      name: 'idp_oauth',
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 600,
    });
    expect(cookie.value.split('.')).toHaveLength(3); // state.verifier.signature
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('uses fresh values every time', async () => {
    const ctx = setup();
    const a = await startLogin(ctx);
    const b = await startLogin(ctx);
    expect(a.state).not.toBe(b.state);
    expect(a.verifier).not.toBe(b.verifier);
  });
});

describe('GET /auth/github/callback', () => {
  it('signs an org owner in as admin and sets an HttpOnly session cookie', async () => {
    const ctx = setup();
    const { res, session, cookieHeader } = await login(ctx);

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`${PUBLIC_URL}/`);
    expect(session).toMatchObject({
      name: 'idp_session',
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 8 * 3600,
    });
    expect(session?.secure).toBeFalsy(); // http://127.0.0.1 can't use Secure cookies
    // The state cookie is single-use.
    expect(res.cookies.find((c) => c.name === 'idp_oauth')?.value).toBe('');

    const [call] = ctx.fake.calls;
    expect(call).toMatchObject({
      code: 'the-code',
      redirectUri: `${PUBLIC_URL}/api/auth/github/callback`,
      org: 'node-idp-apps',
    });
    expect(call?.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const meRes = await me(ctx, cookieHeader);
    expect(meRes.statusCode).toBe(200);
    expect(meResponse.parse(meRes.json()).user).toMatchObject({
      githubLogin: 'owner',
      role: 'admin',
    });
    expect(ctx.audit.map((a) => a.action)).toEqual(['user.signed_in']);
  });

  it('stores only a hash of the session token', async () => {
    const ctx = setup();
    const { session } = await login(ctx);
    const stored = [...ctx.sessions.keys()];
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0]).not.toContain(Buffer.from(session?.value ?? '').toString('hex'));
  });

  it('gives other org members the viewer role', async () => {
    const ctx = setup();
    const { cookieHeader } = await login(ctx, answer('dev', 2));
    expect(meResponse.parse((await me(ctx, cookieHeader)).json()).user.role).toBe('viewer');
  });

  it('keeps an existing role on the next sign-in and picks up a renamed login', async () => {
    const ctx = setup();
    await login(ctx, answer('dev', 2));
    const [user] = ctx.users;
    Object.assign(user ?? {}, { role: 'developer' });

    const { cookieHeader } = await login(
      ctx,
      answer('dev-renamed', 2, { status: 'member', orgRole: 'admin' }),
    );
    expect(meResponse.parse((await me(ctx, cookieHeader)).json()).user).toMatchObject({
      githubLogin: 'dev-renamed',
      role: 'developer',
    });
    expect(ctx.users).toHaveLength(1);
  });

  it.each([
    [{ status: 'not_member' } as const, 'not_member'],
    [{ status: 'restricted' } as const, 'org_restricted'],
  ])('refuses %j and records it', async (membership, error) => {
    const ctx = setup();
    const { res, session } = await login(ctx, answer('stranger', 9, membership));

    expect(res.headers.location).toBe(`${PUBLIC_URL}/login?error=${error}`);
    expect(session).toBeUndefined();
    expect(ctx.users).toHaveLength(0);
    expect(ctx.audit).toEqual([
      expect.objectContaining({
        actorType: 'github',
        action: 'user.sign_in_denied',
        data: { githubId: 9, githubLogin: 'stranger', reason: error },
      }),
    ]);
  });

  it('refuses a state that does not match the cookie, without calling GitHub', async () => {
    const ctx = setup();
    const { cookie } = await startLogin(ctx);
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/auth/github/callback?code=c&state=${'A'.repeat(43)}`,
      cookies: { [cookie.name]: cookie.value },
    });
    expect(res.headers.location).toBe(`${PUBLIC_URL}/login?error=expired`);
    expect(ctx.fake.calls).toHaveLength(0);
  });

  it('refuses a callback without the state cookie (another browser, or replayed)', async () => {
    const ctx = setup();
    const { state } = await startLogin(ctx);
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/auth/github/callback?code=c&state=${state}`,
    });
    expect(res.headers.location).toBe(`${PUBLIC_URL}/login?error=expired`);
    expect(ctx.fake.calls).toHaveLength(0);
  });

  it('refuses a state cookie with a forged signature', async () => {
    const ctx = setup();
    const { cookie, state, verifier } = await startLogin(ctx);
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/auth/github/callback?code=c&state=${state}`,
      cookies: { [cookie.name]: `${state}.${verifier}.forged` },
    });
    expect(res.headers.location).toBe(`${PUBLIC_URL}/login?error=expired`);
    expect(ctx.fake.calls).toHaveLength(0);
  });

  it('reports a cancelled sign-in', async () => {
    const ctx = setup();
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/auth/github/callback?error=access_denied&state=x',
    });
    expect(res.headers.location).toBe(`${PUBLIC_URL}/login?error=denied`);
  });

  it.each([
    ['invalid_grant', 'expired'],
    ['upstream', 'failed'],
  ] as const)('maps a GitHub %s error to %s', async (reason, error) => {
    const ctx = setup();
    const { res } = await login(ctx, () =>
      Promise.reject(new IdentityProviderError(reason, 'GitHub token exchange: x')),
    );
    expect(res.headers.location).toBe(`${PUBLIC_URL}/login?error=${error}`);
  });
});

describe('sessions', () => {
  it('answers 401 without a session or with a malformed or unknown one', async () => {
    const ctx = setup();
    for (const cookie of ['', 'idp_session=garbage', `idp_session=${'A'.repeat(43)}`]) {
      const res = await me(ctx, cookie);
      expect(res.statusCode).toBe(401);
      expect(errorResponse.parse(res.json()).error.code).toBe('UNAUTHORIZED');
    }
  });

  it('expires after the session lifetime', async () => {
    let clock = new Date('2026-12-13T08:00:00Z');
    const ctx = setup({ now: () => clock });
    const { cookieHeader } = await login(ctx);
    expect((await me(ctx, cookieHeader)).statusCode).toBe(200);

    clock = new Date('2026-12-13T16:00:00Z'); // exactly 8 h later
    expect((await me(ctx, cookieHeader)).statusCode).toBe(401);
    expect(ctx.sessions.size).toBe(0); // expired sessions are deleted
  });

  it('logs out: deletes the session, clears the cookie, records it', async () => {
    const ctx = setup();
    const { cookieHeader } = await login(ctx);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie: cookieHeader, ...ORIGIN },
    });

    expect(res.statusCode).toBe(204);
    expect(res.cookies.find((c) => c.name === 'idp_session')?.value).toBe('');
    expect((await me(ctx, cookieHeader)).statusCode).toBe(401);
    expect(ctx.audit.map((a) => a.action)).toEqual(['user.signed_in', 'user.signed_out']);
  });

  it('uses __Host- cookies with Secure when served over https', async () => {
    const ctx = setup({ publicUrl: 'https://idp.example.com' });
    const { cookie } = await startLogin(ctx);
    expect(cookie).toMatchObject({ name: '__Host-idp_oauth', secure: true });
    const { session } = await login(ctx);
    expect(session).toMatchObject({ name: '__Host-idp_session', secure: true, path: '/' });
  });
});

describe('cross-site requests', () => {
  it.each([
    ['a foreign Origin', { origin: 'https://evil.example' }],
    ['no Origin', {}],
  ])('refuses a state-changing request with a cookie and %s', async (_, headers) => {
    const ctx = setup();
    const { cookieHeader } = await login(ctx);
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie: cookieHeader, ...headers },
    });

    expect(res.statusCode).toBe(403);
    expect(errorResponse.parse(res.json()).error.message).toBe('Cross-site request refused');
    expect((await me(ctx, cookieHeader)).statusCode).toBe(200); // still signed in
  });
});

describe('roles', () => {
  async function adminAndViewer() {
    const ctx = setup();
    const admin = await login(ctx, answer('owner', 1, { status: 'member', orgRole: 'admin' }));
    const viewer = await login(ctx, answer('dev', 2));
    const viewerId = ctx.users.find((u) => u.githubLogin === 'dev')?.id ?? '';
    const adminId = ctx.users.find((u) => u.githubLogin === 'owner')?.id ?? '';
    return { ctx, admin: admin.cookieHeader, viewer: viewer.cookieHeader, viewerId, adminId };
  }

  const patch = (ctx: Setup, id: string, cookie: string, payload: unknown) =>
    ctx.app.inject({
      method: 'PATCH',
      url: `/users/${id}`,
      headers: { cookie, ...ORIGIN },
      payload: payload as Record<string, unknown>,
    });

  it('lets an admin list users, and refuses a viewer', async () => {
    const { ctx, admin, viewer } = await adminAndViewer();

    const ok = await ctx.app.inject({ method: 'GET', url: '/users', headers: { cookie: admin } });
    expect(ok.statusCode).toBe(200);
    expect(userListResponse.parse(ok.json()).users.map((u) => u.githubLogin)).toEqual([
      'owner',
      'dev',
    ]);

    const denied = await ctx.app.inject({
      method: 'GET',
      url: '/users',
      headers: { cookie: viewer },
    });
    expect(denied.statusCode).toBe(403);
    expect(errorResponse.parse(denied.json()).error).toMatchObject({
      code: 'FORBIDDEN',
      message: 'Requires the admin role',
    });
  });

  it('lets an admin change a role; the change applies to live sessions at once', async () => {
    const { ctx, admin, viewer, viewerId, adminId } = await adminAndViewer();

    const res = await patch(ctx, viewerId, admin, { role: 'admin' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: viewerId, role: 'admin' });
    expect(ctx.audit.at(-1)).toMatchObject({
      action: 'user.role_changed',
      actorId: adminId,
      subjectId: viewerId,
      data: { from: 'viewer', to: 'admin' },
    });
    // The promoted user's existing session sees the new role immediately.
    expect(
      (await ctx.app.inject({ method: 'GET', url: '/users', headers: { cookie: viewer } }))
        .statusCode,
    ).toBe(200);
  });

  it("refuses to change one's own role (the last admin can't lock everyone out)", async () => {
    const { ctx, admin, adminId } = await adminAndViewer();
    const res = await patch(ctx, adminId, admin, { role: 'viewer' });
    expect(res.statusCode).toBe(409);
    expect(ctx.users.find((u) => u.id === adminId)?.role).toBe('admin');
  });

  it('refuses a viewer, an unknown role, extra fields and unknown users', async () => {
    const { ctx, admin, viewer, viewerId, adminId } = await adminAndViewer();
    expect((await patch(ctx, adminId, viewer, { role: 'viewer' })).statusCode).toBe(403);
    expect((await patch(ctx, viewerId, admin, { role: 'root' })).statusCode).toBe(400);
    expect(
      (await patch(ctx, viewerId, admin, { role: 'admin', githubLogin: 'x' })).statusCode,
    ).toBe(400);
    expect((await patch(ctx, 'not-a-uuid', admin, { role: 'admin' })).statusCode).toBe(400);
    expect(
      (await patch(ctx, '01937a4e-1234-7000-8000-000000000001', admin, { role: 'admin' }))
        .statusCode,
    ).toBe(404);
  });

  it('answers 401 (not 403) when not signed in', async () => {
    const ctx = setup();
    expect((await ctx.app.inject({ method: 'GET', url: '/users' })).statusCode).toBe(401);
  });

  it('leaves /healthz and /readyz open', async () => {
    const ctx = setup();
    expect((await ctx.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
  });
});
