import { IdentityProviderError } from '@idp/domain';
import { describe, expect, it } from 'vitest';
import { createGitHubOAuth, OAUTH_SCOPE } from './oauth.ts';

const CLIENT_ID = 'Ov23liTestClient0001';
const CLIENT_SECRET = 'c'.repeat(40);
const TOKEN = 'gho_test-token-value';
const CODE = 'one-time-code-value';
const request = {
  code: CODE,
  codeVerifier: 'v'.repeat(43),
  redirectUri: 'http://127.0.0.1:5173/api/auth/github/callback',
  org: 'node-idp-apps',
};

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}
type Route = Response | (() => Response | Promise<Response>);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake GitHub: routes are "METHOD url"; unknown routes answer 599. */
function fakeGitHub(overrides: Record<string, Route> = {}) {
  const routes: Record<string, Route> = {
    'POST https://github.com/login/oauth/access_token': () =>
      json({ access_token: TOKEN, token_type: 'bearer', scope: OAUTH_SCOPE }),
    'GET https://api.github.com/user': () => json({ id: 42, login: 'octocat', name: 'Octo Cat' }),
    'GET https://api.github.com/user/memberships/orgs/node-idp-apps': () =>
      json({ state: 'active', role: 'admin' }),
    [`DELETE https://api.github.com/applications/${CLIENT_ID}/token`]: () =>
      new Response(null, { status: 204 }),
    ...overrides,
  };
  const calls: Call[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const method = init?.method ?? 'GET';
    const url = input instanceof Request ? input.url : String(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const raw = init?.body;
    const body = typeof raw === 'string' || raw instanceof URLSearchParams ? raw.toString() : '';
    calls.push({ method, url, headers, body });
    const route = routes[`${method} ${url}`];
    if (!route) return new Response('no route', { status: 599 });
    return typeof route === 'function' ? route() : route;
  };
  const provider = createGitHubOAuth({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    fetch: fetchFn,
    timeoutMs: 50,
  });
  return { provider, calls };
}

async function failure(promise: Promise<unknown>): Promise<IdentityProviderError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IdentityProviderError) return error;
    throw error;
  }
  throw new Error('expected an IdentityProviderError');
}

/** Nothing sensitive may appear in an error message. */
function expectNoSecrets(error: Error): void {
  for (const secret of [CLIENT_SECRET, TOKEN, CODE]) expect(error.message).not.toContain(secret);
}

describe('authorizeUrl', () => {
  it('asks only for read:org, uses PKCE S256 and never contains the secret', () => {
    const { provider } = fakeGitHub();
    const url = new URL(
      provider.authorizeUrl({
        state: 'state-1',
        codeChallenge: 'challenge-1',
        redirectUri: request.redirectUri,
      }),
    );

    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: request.redirectUri,
      scope: 'read:org',
      state: 'state-1',
      code_challenge: 'challenge-1',
      code_challenge_method: 'S256',
      allow_signup: 'false',
    });
    expect(url.toString()).not.toContain(CLIENT_SECRET);
  });
});

describe('authenticate', () => {
  it('returns identity and membership, then revokes the token', async () => {
    const { provider, calls } = fakeGitHub();

    await expect(provider.authenticate(request)).resolves.toEqual({
      identity: { id: 42, login: 'octocat', name: 'Octo Cat' },
      membership: { status: 'member', orgRole: 'admin' },
      tokenRevoked: true,
    });

    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'POST /login/oauth/access_token',
      'GET /user',
      'GET /user/memberships/orgs/node-idp-apps',
      `DELETE /applications/${CLIENT_ID}/token`,
    ]);
    const [exchange, user, , revoke] = calls;
    expect(Object.fromEntries(new URLSearchParams(exchange?.body))).toEqual({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      code: CODE,
      redirect_uri: request.redirectUri,
      code_verifier: request.codeVerifier,
    });
    expect(user?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(user?.headers['user-agent']).toBe('node-idp');
    expect(revoke?.headers.authorization).toBe(
      `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
    );
    expect(JSON.parse(revoke?.body ?? '{}')).toEqual({ access_token: TOKEN });
  });

  it.each([
    [json({ state: 'active', role: 'member' }), { status: 'member', orgRole: 'member' }],
    [json({ state: 'pending', role: 'admin' }), { status: 'not_member' }],
    [json({ state: 'active', role: 'billing_manager' }), { status: 'not_member' }],
    [json({ message: 'Not Found' }, 404), { status: 'not_member' }],
    [json({ message: 'OAuth App access restrictions' }, 403), { status: 'restricted' }],
  ])('maps membership answer #%# to %j', async (answer, membership) => {
    const { provider } = fakeGitHub({
      'GET https://api.github.com/user/memberships/orgs/node-idp-apps': () => answer,
    });
    await expect(provider.authenticate(request)).resolves.toMatchObject({ membership });
  });

  it.each(['bad_verification_code', 'invalid_grant'])(
    'reports a rejected code (%s) as invalid_grant',
    async (code) => {
      const { provider, calls } = fakeGitHub({
        'POST https://github.com/login/oauth/access_token': () =>
          json({ error: code, error_description: `the code ${CODE} is bad` }),
      });
      const error = await failure(provider.authenticate(request));
      expect(error.reason).toBe('invalid_grant');
      expect(error.message).toBe(`GitHub token exchange: ${code}`);
      expectNoSecrets(error);
      expect(calls).toHaveLength(1); // no token, nothing to look up or revoke
    },
  );

  it.each([
    ['other GitHub error', () => json({ error: 'incorrect_client_credentials' })],
    ['HTTP 500', () => json({}, 500)],
    ['not JSON', () => new Response('<html>', { status: 200 })],
    ['no token', () => json({ token_type: 'bearer' })],
  ])('reports a failed exchange (%s) as upstream', async (_, route) => {
    const { provider } = fakeGitHub({ 'POST https://github.com/login/oauth/access_token': route });
    const error = await failure(provider.authenticate(request));
    expect(error.reason).toBe('upstream');
    expectNoSecrets(error);
  });

  it('revokes the token even when a lookup fails', async () => {
    const { provider, calls } = fakeGitHub({
      'GET https://api.github.com/user': () => json({ message: 'Bad credentials' }, 401),
    });
    const error = await failure(provider.authenticate(request));
    expect(error.reason).toBe('upstream');
    expect(error.message).toBe('GitHub user lookup: unexpected status 401');
    expect(calls.at(-1)?.method).toBe('DELETE');
  });

  it('rejects a user record of the wrong shape', async () => {
    const { provider } = fakeGitHub({
      'GET https://api.github.com/user': () => json({ id: 'x', login: '' }),
    });
    expect((await failure(provider.authenticate(request))).reason).toBe('upstream');
  });

  it('still signs in when revocation fails, and says so', async () => {
    const { provider } = fakeGitHub({
      [`DELETE https://api.github.com/applications/${CLIENT_ID}/token`]: () => json({}, 500),
    });
    await expect(provider.authenticate(request)).resolves.toMatchObject({ tokenRevoked: false });
  });

  it('turns network errors into upstream errors without secrets', async () => {
    const provider = createGitHubOAuth({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      fetch: () => Promise.reject(new TypeError(`connect failed ${CLIENT_SECRET}`)),
    });
    const error = await failure(provider.authenticate(request));
    expect(error.reason).toBe('upstream');
    expect(error.message).toBe('GitHub token exchange: request failed');
  });

  it('gives up after the timeout', async () => {
    const hang: typeof fetch = (_, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      });
    const provider = createGitHubOAuth({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      fetch: hang,
      timeoutMs: 20,
    });
    const started = performance.now();
    expect((await failure(provider.authenticate(request))).reason).toBe('upstream');
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
