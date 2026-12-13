import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './load-config.ts';
import { githubOAuthEnv, sessionEnv, workerEnv } from './schemas.ts';

const oauth = {
  GITHUB_OAUTH_CLIENT_ID: 'Ov23liAbCdEfGhIjKlMn',
  GITHUB_OAUTH_CLIENT_SECRET: 'f'.repeat(40),
  GITHUB_ORG: 'node-idp-apps',
};
const session = { SESSION_SECRET: 's'.repeat(64) };

function problems(fn: () => unknown): readonly string[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('githubOAuthEnv', () => {
  it('accepts a client ID, secret and org', () => {
    expect(loadConfig({ oauth: githubOAuthEnv }, oauth).oauth).toEqual(oauth);
  });

  it('requires all three and never prints the secret', () => {
    const found = problems(() =>
      loadConfig({ oauth: githubOAuthEnv }, { GITHUB_OAUTH_CLIENT_SECRET: 'short-secret' }),
    );
    expect(found).toEqual([
      'GITHUB_OAUTH_CLIENT_ID: is required',
      'GITHUB_OAUTH_CLIENT_SECRET: is too small (minimum 20)',
      'GITHUB_ORG: is required',
    ]);
    expect(found.join(' ')).not.toContain('short-secret');
  });

  it('rejects an org name that is not a GitHub name', () => {
    expect(
      problems(() => loadConfig({ oauth: githubOAuthEnv }, { ...oauth, GITHUB_ORG: 'a/b' })),
    ).toEqual(['GITHUB_ORG: has an invalid format']);
  });
});

describe('sessionEnv', () => {
  it('defaults to 8 hours and the local web address', () => {
    expect(loadConfig({ session: sessionEnv }, session).session).toEqual({
      ...session,
      SESSION_TTL_HOURS: 8,
      RATE_LIMIT_PER_MIN: 300,
      TRUST_PROXY: false,
      IDP_PUBLIC_URL: 'http://127.0.0.1:5173',
    });
  });

  it('drops a trailing slash from the public URL', () => {
    const config = loadConfig(
      { session: sessionEnv },
      { ...session, IDP_PUBLIC_URL: 'https://idp.example.com/' },
    );
    expect(config.session.IDP_PUBLIC_URL).toBe('https://idp.example.com');
  });

  it.each([
    [{ SESSION_SECRET: 'too-short' }, 'SESSION_SECRET'],
    [{ ...session, SESSION_TTL_HOURS: '48' }, 'SESSION_TTL_HOURS'],
    [{ ...session, IDP_PUBLIC_URL: 'javascript:alert(1)' }, 'IDP_PUBLIC_URL'],
    [{ ...session, IDP_PUBLIC_URL: 'ftp://example.com' }, 'IDP_PUBLIC_URL'],
  ])('rejects %j', (env, key) => {
    const found = problems(() => loadConfig({ session: sessionEnv }, env));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(new RegExp(`^${key}: `));
  });
});

describe('workerEnv', () => {
  it('has safe defaults', () => {
    expect(loadConfig({ worker: workerEnv }, {}).worker).toEqual({
      OUTBOX_POLL_MS: 1000,
      OUTBOX_BATCH_SIZE: 50,
      OUTBOX_MAX_ATTEMPTS: 10,
    });
  });

  it.each([
    ['OUTBOX_POLL_MS', '10'],
    ['OUTBOX_POLL_MS', '999999'],
    ['OUTBOX_BATCH_SIZE', '0'],
    ['OUTBOX_BATCH_SIZE', '501'],
    ['OUTBOX_MAX_ATTEMPTS', '0'],
    ['OUTBOX_MAX_ATTEMPTS', 'many'],
  ])('rejects %s=%s', (key, value) => {
    const found = problems(() => loadConfig({ worker: workerEnv }, { [key]: value }));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(new RegExp(`^${key}: `));
  });
});
