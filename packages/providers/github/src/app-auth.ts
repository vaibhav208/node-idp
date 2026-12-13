import { createSign } from 'node:crypto';
import { RepositoryHostError } from '@idp/domain';
import { z } from 'zod';

export interface GitHubAppAuthOptions {
  readonly appId: string;
  /** The app's private key (PEM). Never logged. */
  readonly privateKey: string;
  readonly installationId: string;
  readonly fetch?: typeof fetch;
  readonly apiBaseUrl?: string;
  readonly timeoutMs?: number;
  /** Injected in tests. */
  readonly now?: () => number;
}

/** Gives out a short-lived installation token, fetching a new one shortly before the old one expires. */
export interface TokenSource {
  token(): Promise<string>;
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString('base64url');
const tokenResponse = z.object({ token: z.string().min(1), expires_at: z.iso.datetime() });
const REFRESH_BEFORE_MS = 60_000;

/** The app's own JWT (RS256, 9 minutes) that GitHub exchanges for an installation token. */
export function signAppJwt(appId: string, privateKey: string, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000) - 60; // allow clock skew
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
    JSON.stringify({ iat, exp: iat + 600 - 60, iss: appId }),
  )}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(privateKey);
  return `${unsigned}.${b64url(signature)}`;
}

export function createGitHubAppAuth(options: GitHubAppAuthOptions): TokenSource {
  const doFetch = options.fetch ?? fetch;
  const base = options.apiBaseUrl ?? 'https://api.github.com';
  const now = options.now ?? Date.now;
  let cached: { token: string; expiresAt: number } | undefined;
  let inflight: Promise<string> | undefined;

  async function refresh(): Promise<string> {
    let response: Response;
    try {
      response = await doFetch(
        `${base}/app/installations/${encodeURIComponent(options.installationId)}/access_tokens`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${signAppJwt(options.appId, options.privateKey, now())}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': 'node-idp',
          },
          signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        },
      );
    } catch {
      throw new RepositoryHostError('upstream', 'GitHub App token request failed');
    }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      throw new RepositoryHostError(
        'forbidden',
        'GitHub rejected the app credentials or installation',
      );
    }
    const parsed = tokenResponse.safeParse(await response.json().catch(() => null));
    if (!response.ok || !parsed.success) {
      throw new RepositoryHostError('upstream', 'GitHub App token request failed');
    }
    cached = { token: parsed.data.token, expiresAt: Date.parse(parsed.data.expires_at) };
    return parsed.data.token;
  }

  return {
    token() {
      if (cached && cached.expiresAt - REFRESH_BEFORE_MS > now())
        return Promise.resolve(cached.token);
      // One refresh at a time, shared by concurrent callers.
      inflight ??= refresh().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
  };
}
