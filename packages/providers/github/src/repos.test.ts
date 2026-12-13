import { generateKeyPairSync, createVerify } from 'node:crypto';
import { RepositoryHostError } from '@idp/domain';
import sodium from 'libsodium-wrappers';
import { describe, expect, it } from 'vitest';
import { createGitHubAppAuth, signAppJwt } from './app-auth.ts';
import { createGitHubRepositories } from './repos.ts';

interface Call {
  method: string;
  path: string;
  body: unknown;
  auth: string | null;
}
type Handler = (
  call: Call,
) => { status?: number; json?: unknown; headers?: Record<string, string> } | undefined;

function fake(handler: Handler) {
  const calls: Call[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    const call: Call = {
      method: init.method ?? 'GET',
      path: new URL(url).pathname,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      auth: new Headers(init.headers).get('authorization'),
    };
    calls.push(call);
    const out = handler(call) ?? { status: 404, json: { message: 'Not Found' } };
    return Promise.resolve(
      new Response(out.status === 204 ? null : JSON.stringify(out.json ?? {}), {
        status: out.status ?? 200,
        headers: out.headers,
      }),
    );
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

const SHA = (n: number) => String(n).repeat(40).slice(0, 40);
const auth = { token: () => Promise.resolve('tok-123') };
const make = (handler: Handler) => {
  const f = fake(handler);
  return {
    ...f,
    host: createGitHubRepositories({
      org: 'node-idp-apps',
      auth,
      fetch: f.fetcher,
      concurrency: 2,
    }),
  };
};
const reasonOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RepositoryHostError) return error;
    throw error;
  }
  return undefined;
};

describe('createRepository', () => {
  it('creates a public org repo with an initial commit and maps the answer', async () => {
    const { host, calls } = make(() => ({
      status: 201,
      json: {
        id: 42,
        owner: { id: 7 },
        name: 'hello',
        full_name: 'node-idp-apps/hello',
        default_branch: 'main',
        html_url: 'https://github.com/node-idp-apps/hello',
      },
    }));
    const info = await host.createRepository({ name: 'hello', description: 'd' });
    expect(info).toEqual({
      id: 42,
      ownerId: 7,
      name: 'hello',
      fullName: 'node-idp-apps/hello',
      defaultBranch: 'main',
      htmlUrl: 'https://github.com/node-idp-apps/hello',
    });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/orgs/node-idp-apps/repos',
      auth: 'Bearer tok-123',
    });
    expect(calls[0]?.body).toMatchObject({ name: 'hello', private: false, auto_init: true });
  });

  it('maps GitHub failures to reasons without leaking the token', async () => {
    const cases: [number, Record<string, string>, unknown, string][] = [
      [422, {}, { message: 'name already exists on this account' }, 'already_exists'],
      [404, {}, {}, 'not_found'],
      [403, {}, {}, 'forbidden'],
      [403, { 'x-ratelimit-remaining': '0' }, {}, 'rate_limited'],
      [500, {}, {}, 'upstream'],
    ];
    for (const [status, headers, json, expected] of cases) {
      const { host } = make(() => ({ status, headers, json }));
      const error = await reasonOf(host.createRepository({ name: 'hello' }));
      expect(error?.reason).toBe(expected);
      expect(error?.message).not.toContain('tok-123');
    }
  });

  it('refuses unsafe repository names before any request', async () => {
    const { host, calls } = make(() => undefined);
    expect((await reasonOf(host.createRepository({ name: '../x' })))?.reason).toBe('upstream');
    expect((await reasonOf(host.configureOidc('a/b')))?.reason).toBe('upstream');
    expect(calls).toHaveLength(0);
  });

  it('treats an unexpected answer shape as an upstream error', async () => {
    const { host } = make(() => ({ status: 201, json: { nope: true } }));
    expect((await reasonOf(host.createRepository({ name: 'hello' })))?.reason).toBe('upstream');
  });
});

describe('commitFiles', () => {
  it('uploads blobs, builds one replacing tree and a commit on the branch tip, then moves the ref', async () => {
    let blobs = 0;
    const { host, calls } = make((c) => {
      if (c.method === 'GET' && c.path.endsWith('/git/ref/heads/main'))
        return { json: { object: { sha: SHA(1) } } };
      if (c.path.endsWith('/git/blobs')) return { status: 201, json: { sha: SHA(2 + blobs++) } };
      if (c.path.endsWith('/git/trees')) return { status: 201, json: { sha: SHA(7) } };
      if (c.path.endsWith('/git/commits')) return { status: 201, json: { sha: SHA(8) } };
      if (c.method === 'PATCH') return { json: {} };
      return undefined;
    });
    const files = new Map([
      ['package.json', new TextEncoder().encode('{}')],
      ['src/a.js', new TextEncoder().encode('x')],
      ['src/b.js', new TextEncoder().encode('y')],
    ]);
    const result = await host.commitFiles({
      repo: 'hello',
      branch: 'main',
      message: 'Initial',
      files,
    });
    expect(result.sha).toBe(SHA(8));

    const tree = calls.find((c) => c.path.endsWith('/git/trees'))?.body as {
      tree: { path: string; sha: string }[];
      base_tree?: string;
    };
    expect(tree.base_tree).toBeUndefined(); // replace, don't merge
    expect(tree.tree.map((t) => t.path)).toEqual(['package.json', 'src/a.js', 'src/b.js']);
    expect(new Set(tree.tree.map((t) => t.sha)).size).toBe(3);
    expect(calls.find((c) => c.path.endsWith('/git/blobs'))?.body).toEqual({
      content: Buffer.from('{}').toString('base64'),
      encoding: 'base64',
    });
    expect(calls.find((c) => c.path.endsWith('/git/commits'))?.body).toMatchObject({
      tree: SHA(7),
      parents: [SHA(1)],
    });
    const last = calls.at(-1);
    expect(last).toMatchObject({
      method: 'PATCH',
      path: '/repos/node-idp-apps/hello/git/refs/heads/main',
    });
    expect(last?.body).toEqual({ sha: SHA(8), force: false });
  });

  it('stops and reports when a blob upload fails; the branch is not moved', async () => {
    const { host, calls } = make((c) => {
      if (c.method === 'GET') return { json: { object: { sha: SHA(1) } } };
      return { status: 500, json: {} };
    });
    const error = await reasonOf(
      host.commitFiles({
        repo: 'hello',
        branch: 'main',
        message: 'm',
        files: new Map([['a', new Uint8Array([1])]]),
      }),
    );
    expect(error?.reason).toBe('upstream');
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });
});

describe('commitFiles merge mode', () => {
  it('builds the tree on the tip commit tree so other files stay', async () => {
    const { host, calls } = make((c) => {
      if (c.method === 'GET' && c.path.endsWith('/git/ref/heads/main'))
        return { json: { object: { sha: SHA(1) } } };
      if (c.method === 'GET' && c.path.endsWith(`/git/commits/${SHA(1)}`))
        return { json: { tree: { sha: SHA(5) } } };
      if (c.path.endsWith('/git/blobs')) return { status: 201, json: { sha: SHA(2) } };
      if (c.path.endsWith('/git/trees')) return { status: 201, json: { sha: SHA(7) } };
      if (c.path.endsWith('/git/commits')) return { status: 201, json: { sha: SHA(8) } };
      if (c.method === 'PATCH') return { json: {} };
      return undefined;
    });
    await host.commitFiles({
      repo: 'hello',
      branch: 'main',
      message: 'Add workflow',
      mode: 'merge',
      files: new Map([['.github/workflows/deploy.yml', new TextEncoder().encode('x')]]),
    });
    const tree = calls.find((c) => c.path.endsWith('/git/trees'))?.body as { base_tree?: string };
    expect(tree.base_tree).toBe(SHA(5));
    expect(
      calls.find((c) => c.path.endsWith('/git/commits') && c.method === 'POST')?.body,
    ).toMatchObject({ parents: [SHA(1)] });
  });
});

describe('repo settings', () => {
  it('sets the OIDC subject template to repo, context, job_workflow_ref', async () => {
    const { host, calls } = make(() => ({ json: {} }));
    await host.configureOidc('hello');
    expect(calls[0]).toMatchObject({
      method: 'PUT',
      path: '/repos/node-idp-apps/hello/actions/oidc/customization/sub',
    });
    expect(calls[0]?.body).toEqual({
      use_default: false,
      include_claim_keys: ['repo', 'context', 'job_workflow_ref'],
    });
  });

  it('creates the environment', async () => {
    const { host, calls } = make(() => ({ json: {} }));
    await host.ensureEnvironment('hello', 'dev');
    expect(calls[0]).toMatchObject({
      method: 'PUT',
      path: '/repos/node-idp-apps/hello/environments/dev',
    });
  });

  it('creates variables and updates the ones that exist', async () => {
    const { host, calls } = make((c) => {
      if (c.method === 'POST' && (c.body as { name: string }).name === 'OLD')
        return { status: 409, json: {} };
      return { status: 201, json: {} };
    });
    await host.setVariables('hello', { NEW: '1', OLD: '2' });
    expect(calls.map((c) => `${c.method} ${c.path.split('/').slice(-2).join('/')}`)).toEqual([
      'POST actions/variables',
      'POST actions/variables',
      'PATCH variables/OLD',
    ]);
    expect(calls[2]?.body).toEqual({ name: 'OLD', value: '2' });
  });

  it('rejects bad variable names', async () => {
    const { host, calls } = make(() => ({ json: {} }));
    expect((await reasonOf(host.setVariables('hello', { 'a b': '1' })))?.reason).toBe('upstream');
    expect(calls).toHaveLength(0);
  });
});

describe('secrets and variable lists', () => {
  it('encrypts a secret to the repo key (a sealed box only the key holder opens), never sending the value', async () => {
    await sodium.ready;
    const pair = sodium.crypto_box_keypair();
    const { host, calls } = make((c) =>
      c.method === 'GET'
        ? {
            json: {
              key_id: 'k1',
              key: sodium.to_base64(pair.publicKey, sodium.base64_variants.ORIGINAL),
            },
          }
        : { status: 201, json: {} },
    );
    await host.setSecrets('hello', { API_TOKEN: 'super-secret-value' });
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.path).toMatch(/actions\/secrets\/API_TOKEN$/);
    const body = put?.body as { encrypted_value: string; key_id: string };
    expect(body.key_id).toBe('k1');
    expect(JSON.stringify(calls)).not.toContain('super-secret-value');
    const opened = sodium.crypto_box_seal_open(
      sodium.from_base64(body.encrypted_value, sodium.base64_variants.ORIGINAL),
      pair.publicKey,
      pair.privateKey,
    );
    expect(sodium.to_string(opened)).toBe('super-secret-value');
  });

  it('rejects bad secret names before any call', async () => {
    const { host, calls } = make(() => ({ json: {} }));
    expect((await reasonOf(host.setSecrets('hello', { 'bad name': 'x' })))?.reason).toBe(
      'upstream',
    );
    expect(calls).toHaveLength(0);
  });

  it('lists variables with values and secrets by name only', async () => {
    const { host } = make((c) =>
      c.path.includes('/variables')
        ? { json: { total_count: 1, variables: [{ name: 'A', value: '1', extra: true }] } }
        : { json: { total_count: 1, secrets: [{ name: 'S', created_at: 'x' }] } },
    );
    expect(await host.listVariables('hello')).toEqual([{ name: 'A', value: '1' }]);
    expect(await host.listSecretNames('hello')).toEqual(['S']);
  });

  it('lists the latest pipeline runs, newest first', async () => {
    const { host, calls } = make(() => ({
      json: {
        total_count: 1,
        workflow_runs: [
          {
            id: 5,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/node-idp-apps/hello/actions/runs/5',
            head_sha: 'abc1234',
            head_branch: 'main',
            created_at: '2026-12-13T10:00:00Z',
            extra: 1,
          },
        ],
      },
    }));
    expect(await host.listRuns('hello', 500)).toEqual([
      {
        id: 5,
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/node-idp-apps/hello/actions/runs/5',
        sha: 'abc1234',
        branch: 'main',
        createdAt: '2026-12-13T10:00:00Z',
      },
    ]);
    expect(calls[0]?.path).toBe('/repos/node-idp-apps/hello/actions/runs');
  });

  it('recognises a taken repository name from the 422 field errors', async () => {
    const { host } = make(() => ({
      status: 422,
      json: {
        message: 'Repository creation failed.',
        errors: [
          { resource: 'Repository', field: 'name', message: 'name already exists on this account' },
        ],
      },
    }));
    await expect(host.createRepository({ name: 'temp' })).rejects.toMatchObject({
      reason: 'already_exists',
    });
  });

  it('deletes by name', async () => {
    const { host, calls } = make(() => ({ status: 204 }));
    await host.deleteVariable('hello', 'A');
    await host.deleteSecret('hello', 'S');
    expect(calls.map((c) => `${c.method} ${c.path.split('/').slice(-2).join('/')}`)).toEqual([
      'DELETE variables/A',
      'DELETE secrets/S',
    ]);
  });
});

describe('deleteRepository and downloadArchive', () => {
  it('deletes the repo by name, and rejects odd names before any call', async () => {
    const { host, calls } = make(() => ({ status: 204 }));
    await host.deleteRepository('hello');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'DELETE /repos/node-idp-apps/hello',
    ]);
    expect((await reasonOf(host.deleteRepository('../other')))?.reason).toBe('upstream');
    expect(calls).toHaveLength(1);
  });

  it('downloads the tarball bytes, refuses oversized ones and maps a missing repo', async () => {
    const bytes = new Uint8Array([31, 139, 8, 0, 1, 2, 3]);
    const f = (status: number) =>
      createGitHubRepositories({
        org: 'node-idp-apps',
        auth,
        fetch: () => Promise.resolve(new Response(status === 200 ? bytes : null, { status })),
      });
    expect([...(await f(200).downloadArchive('hello', 'main', 100))]).toEqual([...bytes]);
    expect((await reasonOf(f(200).downloadArchive('hello', 'main', 3)))?.message).toContain(
      'too large',
    );
    expect((await reasonOf(f(404).downloadArchive('hello', 'main', 100)))?.reason).toBe(
      'not_found',
    );
    expect((await reasonOf(f(200).downloadArchive('hello', 'main; rm', 100)))?.reason).toBe(
      'upstream',
    );
  });
});

describe('GitHub App auth', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  it('signs a verifiable RS256 JWT for the app', () => {
    const jwt = signAppJwt('12345', pem, 1_800_000_000_000);
    const [h, p, s] = jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    });
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as {
      iss: string;
      iat: number;
      exp: number;
    };
    expect(claims.iss).toBe('12345');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    expect(
      createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(s, 'base64url')),
    ).toBe(true);
  });

  it('caches the installation token and refreshes it before expiry, one request at a time', async () => {
    let now = Date.parse('2026-12-13T10:00:00Z');
    let issued = 0;
    const { fetcher, calls } = fake(() => ({
      status: 201,
      json: {
        token: `inst-${String(++issued)}`,
        expires_at: new Date(now + 3_600_000).toISOString(),
      },
    }));
    const source = createGitHubAppAuth({
      appId: '1',
      privateKey: pem,
      installationId: '99',
      fetch: fetcher,
      now: () => now,
    });

    expect(await Promise.all([source.token(), source.token()])).toEqual(['inst-1', 'inst-1']);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/app/installations/99/access_tokens');
    expect(calls[0]?.auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);

    now += 30 * 60_000;
    expect(await source.token()).toBe('inst-1');
    now += 30 * 60_000; // inside the last minute
    expect(await source.token()).toBe('inst-2');
  });

  it('reports bad credentials as forbidden without echoing the key', async () => {
    const { fetcher } = fake(() => ({ status: 401, json: { message: 'bad' } }));
    const source = createGitHubAppAuth({
      appId: '1',
      privateKey: pem,
      installationId: '99',
      fetch: fetcher,
    });
    const error = await reasonOf(source.token());
    expect(error?.reason).toBe('forbidden');
    expect(error?.message).not.toContain('PRIVATE KEY');
  });
});
