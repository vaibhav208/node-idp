import { RepositoryHostError } from '@idp/domain';
import type {
  CommitFilesRequest,
  CommitInfo,
  CreateRepositoryRequest,
  RepositoryErrorReason,
  RepositoryHost,
  RepositoryInfo,
} from '@idp/domain';
import sodium from 'libsodium-wrappers';
import { z } from 'zod';
import type { TokenSource } from './app-auth.ts';

export interface GitHubRepositoriesOptions {
  /** The org that owns every app repo. */
  readonly org: string;
  readonly auth: TokenSource;
  readonly fetch?: typeof fetch;
  readonly apiBaseUrl?: string;
  readonly timeoutMs?: number;
  /** Blobs uploaded at the same time. Default 8. */
  readonly concurrency?: number;
}

const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;
const ENVIRONMENT = /^[A-Za-z0-9._-]{1,60}$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const publicKey = z.object({ key_id: z.string().min(1), key: z.string().min(1) });
const variableList = z.object({
  variables: z.array(z.object({ name: z.string(), value: z.string() })),
});
const runList = z.object({
  workflow_runs: z.array(
    z.object({
      id: z.number().int(),
      status: z.string().nullable(),
      conclusion: z.string().nullable(),
      html_url: z.url(),
      head_sha: z.string(),
      head_branch: z.string().nullable(),
      created_at: z.string(),
    }),
  ),
});
const secretList = z.object({ secrets: z.array(z.object({ name: z.string() })) });

/** GitHub's secret format: a libsodium sealed box to the repo's public key, base64. */
async function seal(value: string, base64Key: string): Promise<string> {
  await sodium.ready;
  const key = sodium.from_base64(base64Key, sodium.base64_variants.ORIGINAL);
  const sealed = sodium.crypto_box_seal(sodium.from_string(value), key);
  return sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL);
}

const repoResponse = z.object({
  id: z.number().int().positive(),
  owner: z.object({ id: z.number().int().positive() }),
  name: z.string(),
  full_name: z.string(),
  default_branch: z.string(),
  html_url: z.string(),
});
const sha = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) });
const refResponse = z.object({ object: sha });
const commitResponse = z.object({ tree: sha });

export function createGitHubRepositories(options: GitHubRepositoriesOptions): RepositoryHost {
  const doFetch = options.fetch ?? fetch;
  const base = options.apiBaseUrl ?? 'https://api.github.com';
  const org = options.org;

  /** One API call. Errors carry a reason and the HTTP status, never the token or the request body. */
  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await options.auth.token()}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'node-idp',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch (error) {
      if (error instanceof RepositoryHostError) throw error;
      throw new RepositoryHostError('upstream', `GitHub ${method} request failed`);
    }
    if (response.ok)
      return response.status === 204 ? null : await response.json().catch(() => null);

    const detail = (await response.json().catch(() => null)) as {
      message?: unknown;
      errors?: unknown;
    } | null;
    // GitHub puts the useful part of a 422 in errors[].message ("name already exists on this account").
    const fieldErrors = Array.isArray(detail?.errors)
      ? detail.errors.map((e: unknown) =>
          typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string'
            ? e.message
            : '',
        )
      : [];
    const text = [typeof detail?.message === 'string' ? detail.message : '', ...fieldErrors].join(
      ' ',
    );
    let reason: RepositoryErrorReason = 'upstream';
    if (response.status === 404) reason = 'not_found';
    else if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
      reason = 'rate_limited';
    } else if (response.status === 401 || response.status === 403) reason = 'forbidden';
    else if (response.status === 422 && /already exists/i.test(text)) reason = 'already_exists';
    else if (response.status === 409) reason = 'already_exists';
    throw new RepositoryHostError(
      reason,
      `GitHub ${method} failed (HTTP ${String(response.status)})`,
    );
  }

  const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const result = schema.safeParse(value);
    if (!result.success) throw new RepositoryHostError('upstream', 'GitHub answered unexpectedly');
    return result.data;
  };
  const checked = (re: RegExp, value: string, what: string): string => {
    if (!re.test(value)) throw new RepositoryHostError('upstream', `invalid ${what}`);
    return encodeURIComponent(value);
  };
  const repoPath = (repo: string) =>
    `/repos/${encodeURIComponent(org)}/${checked(REPO, repo, 'repository name')}`;

  return {
    async createRepository(request: CreateRepositoryRequest): Promise<RepositoryInfo> {
      checked(REPO, request.name, 'repository name');
      const created = parse(
        repoResponse,
        await call('POST', `/orgs/${encodeURIComponent(org)}/repos`, {
          name: request.name,
          description: request.description ?? '',
          private: false,
          auto_init: true, // the git data API needs a first commit to build on
          has_wiki: false,
          has_projects: false,
        }),
      );
      return {
        id: created.id,
        ownerId: created.owner.id,
        name: created.name,
        fullName: created.full_name,
        defaultBranch: created.default_branch,
        htmlUrl: created.html_url,
      };
    },

    async commitFiles(request: CommitFilesRequest): Promise<CommitInfo> {
      const repo = repoPath(request.repo);
      const branch = checked(BRANCH, request.branch, 'branch');
      const ref = parse(refResponse, await call('GET', `${repo}/git/ref/heads/${branch}`));

      // Merge keeps the branch's files: the new tree is built on the tip's tree.
      const baseTree =
        request.mode === 'merge'
          ? parse(commitResponse, await call('GET', `${repo}/git/commits/${ref.object.sha}`)).tree
              .sha
          : undefined;

      // Blobs first (a few at a time), then one tree, then the commit.
      const entries = [...request.files.entries()];
      const tree: { path: string; mode: '100644'; type: 'blob'; sha: string }[] = new Array<never>(
        entries.length,
      );
      let next = 0;
      const worker = async () => {
        for (let i = next++; i < entries.length; i = next++) {
          const [path, data] = entries[i] ?? ['', new Uint8Array()];
          const blob = parse(
            sha,
            await call('POST', `${repo}/git/blobs`, {
              content: Buffer.from(data).toString('base64'),
              encoding: 'base64',
            }),
          );
          tree[i] = { path, mode: '100644', type: 'blob', sha: blob.sha };
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(options.concurrency ?? 8, entries.length) }, worker),
      );

      const newTree = parse(
        sha,
        await call('POST', `${repo}/git/trees`, {
          tree,
          ...(baseTree === undefined ? {} : { base_tree: baseTree }),
        }),
      );
      const commit = parse(
        sha,
        await call('POST', `${repo}/git/commits`, {
          message: request.message,
          tree: newTree.sha,
          parents: [ref.object.sha],
        }),
      );
      await call('PATCH', `${repo}/git/refs/heads/${branch}`, { sha: commit.sha, force: false });
      return { sha: commit.sha };
    },

    async configureOidc(repo) {
      await call('PUT', `${repoPath(repo)}/actions/oidc/customization/sub`, {
        use_default: false,
        include_claim_keys: ['repo', 'context', 'job_workflow_ref'],
      });
    },

    async ensureEnvironment(repo, environment) {
      await call(
        'PUT',
        `${repoPath(repo)}/environments/${checked(ENVIRONMENT, environment, 'environment')}`,
        {},
      );
    },

    async setVariables(repo, variables) {
      for (const [name, value] of Object.entries(variables)) {
        checked(VARIABLE, name, 'variable name');
        try {
          await call('POST', `${repoPath(repo)}/actions/variables`, { name, value });
        } catch (error) {
          if (!(error instanceof RepositoryHostError) || error.reason !== 'already_exists')
            throw error;
          await call('PATCH', `${repoPath(repo)}/actions/variables/${encodeURIComponent(name)}`, {
            name,
            value,
          });
        }
      }
    },

    async listVariables(repo) {
      const body = await call('GET', `${repoPath(repo)}/actions/variables?per_page=100`);
      return variableList.parse(body).variables;
    },

    async listRuns(repo, limit) {
      const n = Math.min(Math.max(Math.trunc(limit), 1), 30);
      const body = await call('GET', `${repoPath(repo)}/actions/runs?per_page=${n}`);
      return runList.parse(body).workflow_runs.map((r) => ({
        id: r.id,
        status: r.status ?? 'queued',
        conclusion: r.conclusion,
        url: r.html_url,
        sha: r.head_sha,
        branch: r.head_branch,
        createdAt: r.created_at,
      }));
    },

    async listSecretNames(repo) {
      const body = await call('GET', `${repoPath(repo)}/actions/secrets?per_page=100`);
      return secretList.parse(body).secrets.map((x) => x.name);
    },

    async setSecrets(repo, secrets) {
      const entries = Object.entries(secrets);
      if (entries.length === 0) return;
      for (const [name] of entries) checked(VARIABLE, name, 'secret name');
      const key = publicKey.parse(
        await call('GET', `${repoPath(repo)}/actions/secrets/public-key`),
      );
      for (const [name, value] of entries) {
        await call('PUT', `${repoPath(repo)}/actions/secrets/${encodeURIComponent(name)}`, {
          encrypted_value: await seal(value, key.key),
          key_id: key.key_id,
        });
      }
    },

    async deleteVariable(repo, name) {
      checked(VARIABLE, name, 'variable name');
      await call('DELETE', `${repoPath(repo)}/actions/variables/${encodeURIComponent(name)}`);
    },

    async deleteRepository(repo) {
      await call('DELETE', repoPath(repo));
    },

    async downloadArchive(repo, ref, maxBytes) {
      checked(BRANCH, ref, 'ref');
      let response: Response;
      try {
        response = await doFetch(`${base}${repoPath(repo)}/tarball/${ref}`, {
          headers: {
            authorization: `Bearer ${await options.auth.token()}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': 'node-idp',
          },
          redirect: 'follow',
          signal: AbortSignal.timeout((options.timeoutMs ?? 20_000) * 6),
        });
      } catch {
        throw new RepositoryHostError('upstream', 'GitHub archive download failed');
      }
      if (!response.ok) {
        throw new RepositoryHostError(
          response.status === 404
            ? 'not_found'
            : response.status === 403
              ? 'forbidden'
              : 'upstream',
          `GitHub archive download failed (HTTP ${String(response.status)})`,
        );
      }
      const declared = Number(response.headers.get('content-length') ?? '0');
      if (declared > maxBytes)
        throw new RepositoryHostError('upstream', 'the repository is too large to back up');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes)
        throw new RepositoryHostError('upstream', 'the repository is too large to back up');
      return bytes;
    },

    async deleteSecret(repo, name) {
      checked(VARIABLE, name, 'secret name');
      await call('DELETE', `${repoPath(repo)}/actions/secrets/${encodeURIComponent(name)}`);
    },
  };
}
