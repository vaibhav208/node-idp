import { IdentityProviderError } from '@idp/domain';
import type {
  AuthenticatedIdentity,
  AuthenticateRequest,
  AuthorizeRequest,
  ExternalIdentity,
  IdentityProvider,
  OrgMembership,
} from '@idp/domain';
import { z } from 'zod';

export interface GitHubOAuthOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Injected in tests. Defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  /** Per request. Default 10 s. */
  readonly timeoutMs?: number;
  readonly webBaseUrl?: string;
  readonly apiBaseUrl?: string;
}

/** Only identity and org membership: no access to code or repos. */
export const OAUTH_SCOPE = 'read:org';
const API_VERSION = '2022-11-28';
const USER_AGENT = 'node-idp';

const tokenSuccess = z.object({ access_token: z.string().min(1) });
const tokenFailure = z.object({ error: z.string() });
const githubUser = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  name: z.string().nullable(),
});
const githubMembership = z.object({
  state: z.string(),
  role: z.string(),
});

/** GitHub OAuth app sign-in with PKCE. See `IdentityProvider` in @idp/domain. */
export function createGitHubOAuth(options: GitHubOAuthOptions): IdentityProvider {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const web = (options.webBaseUrl ?? 'https://github.com').replace(/\/+$/, '');
  const api = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');

  /** fetch with a timeout; network failures become `upstream` errors naming only the step. */
  async function call(
    step: string,
    url: string,
    init: { method?: string; headers: Record<string, string>; body?: string | URLSearchParams },
  ): Promise<Response> {
    try {
      return await doFetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'user-agent': USER_AGENT, ...init.headers },
      });
    } catch (error) {
      throw new IdentityProviderError('upstream', `GitHub ${step}: request failed`, {
        cause: error,
      });
    }
  }

  async function json(step: string, response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch (error) {
      throw new IdentityProviderError('upstream', `GitHub ${step}: response is not JSON`, {
        cause: error,
      });
    }
  }

  function unexpected(step: string, response: Response): IdentityProviderError {
    return new IdentityProviderError(
      'upstream',
      `GitHub ${step}: unexpected status ${String(response.status)}`,
    );
  }

  const apiHeaders = (token: string) => ({
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': API_VERSION,
  });

  async function exchangeCode(request: AuthenticateRequest): Promise<string> {
    const step = 'token exchange';
    const response = await call(step, `${web}/login/oauth/access_token`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        code: request.code,
        redirect_uri: request.redirectUri,
        code_verifier: request.codeVerifier,
      }),
    });
    if (!response.ok) throw unexpected(step, response);
    const body = await json(step, response);

    const success = tokenSuccess.safeParse(body);
    if (success.success) return success.data.access_token;
    // GitHub answers 200 with { error } for a bad code. Only the error code is
    // kept: it's a fixed GitHub identifier, never user input or a secret.
    const failure = tokenFailure.safeParse(body);
    const code = failure.success ? failure.data.error : 'malformed_response';
    const reason = code === 'bad_verification_code' || code === 'invalid_grant';
    throw new IdentityProviderError(
      reason ? 'invalid_grant' : 'upstream',
      `GitHub ${step}: ${/^[a-z_]{1,64}$/.test(code) ? code : 'error'}`,
    );
  }

  async function getUser(token: string): Promise<ExternalIdentity> {
    const step = 'user lookup';
    const response = await call(step, `${api}/user`, { headers: apiHeaders(token) });
    if (!response.ok) throw unexpected(step, response);
    const parsed = githubUser.safeParse(await json(step, response));
    if (!parsed.success) throw new IdentityProviderError('upstream', `GitHub ${step}: bad shape`);
    return parsed.data;
  }

  async function getMembership(token: string, org: string): Promise<OrgMembership> {
    const step = 'org membership';
    const response = await call(step, `${api}/user/memberships/orgs/${encodeURIComponent(org)}`, {
      headers: apiHeaders(token),
    });
    // 404: not a member. 403: the org restricts third-party OAuth apps.
    if (response.status === 404) return { status: 'not_member' };
    if (response.status === 403) return { status: 'restricted' };
    if (!response.ok) throw unexpected(step, response);
    const parsed = githubMembership.safeParse(await json(step, response));
    if (!parsed.success) throw new IdentityProviderError('upstream', `GitHub ${step}: bad shape`);

    const { state, role } = parsed.data;
    // Pending invitations and billing managers are not members.
    if (state !== 'active' || (role !== 'admin' && role !== 'member')) {
      return { status: 'not_member' };
    }
    return { status: 'member', orgRole: role };
  }

  /** DELETE /applications/{client_id}/token: the platform keeps no GitHub token. */
  async function revoke(token: string): Promise<boolean> {
    try {
      const basic = Buffer.from(`${options.clientId}:${options.clientSecret}`).toString('base64');
      const response = await call(
        'token revocation',
        `${api}/applications/${encodeURIComponent(options.clientId)}/token`,
        {
          method: 'DELETE',
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Basic ${basic}`,
            'content-type': 'application/json',
            'x-github-api-version': API_VERSION,
          },
          body: JSON.stringify({ access_token: token }),
        },
      );
      return response.status === 204;
    } catch {
      return false;
    }
  }

  return {
    authorizeUrl(request: AuthorizeRequest): string {
      const params = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: request.redirectUri,
        scope: OAUTH_SCOPE,
        state: request.state,
        code_challenge: request.codeChallenge,
        code_challenge_method: 'S256',
        allow_signup: 'false',
      });
      return `${web}/login/oauth/authorize?${params.toString()}`;
    },

    async authenticate(request: AuthenticateRequest): Promise<AuthenticatedIdentity> {
      const token = await exchangeCode(request);
      let identity: ExternalIdentity;
      let membership: OrgMembership;
      try {
        identity = await getUser(token);
        membership = await getMembership(token, request.org);
      } catch (error) {
        await revoke(token); // revoke also when a lookup failed
        throw error;
      }
      return { identity, membership, tokenRevoked: await revoke(token) };
    },
  };
}
