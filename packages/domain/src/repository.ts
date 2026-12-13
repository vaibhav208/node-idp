/**
 * Port: the place app code lives (GitHub). Implementations authenticate
 * themselves; callers never handle tokens.
 */
export interface RepositoryHost {
  /** Create a new public repo in the platform's org, with an initial commit so it can be pushed to. */
  createRepository(request: CreateRepositoryRequest): Promise<RepositoryInfo>;
  /**
   * Commit `files` to the branch in one commit: `replace` (default) makes them the whole content,
   * `merge` adds or overwrites only these paths and keeps everything else.
   */
  commitFiles(request: CommitFilesRequest): Promise<CommitInfo>;
  /**
   * Make deploy access depend on this repo's immutable IDs and the calling
   * workflow (OIDC subject: repo, context, job_workflow_ref; D15, D19).
   */
  configureOidc(repo: string): Promise<void>;
  /** Create the GitHub environment if missing (OIDC trust names it). */
  ensureEnvironment(repo: string, environment: string): Promise<void>;
  /** Create or update repo variables (not secrets). */
  setVariables(repo: string, variables: Readonly<Record<string, string>>): Promise<void>;
  /** Repo variables with their values (variables are not secret). */
  listVariables(
    repo: string,
  ): Promise<readonly { readonly name: string; readonly value: string }[]>;
  /** Names of the repo secrets; GitHub never returns their values. */
  listSecretNames(repo: string): Promise<readonly string[]>;
  /** Create or update repo secrets. Values are encrypted before they leave the platform. */
  setSecrets(repo: string, secrets: Readonly<Record<string, string>>): Promise<void>;
  deleteVariable(repo: string, name: string): Promise<void>;
  deleteSecret(repo: string, name: string): Promise<void>;
  /** Permanently delete the repository (take a backup first). */
  deleteRepository(repo: string): Promise<void>;
  /** The code at `ref` as a .tar.gz, for backups. Refuses archives bigger than `maxBytes`. */
  downloadArchive(repo: string, ref: string, maxBytes: number): Promise<Uint8Array>;
  /** The latest pipeline (GitHub Actions) runs, newest first. */
  listRuns(repo: string, limit: number): Promise<PipelineRun[]>;
}

export interface PipelineRun {
  readonly id: number;
  /** queued | in_progress | completed (GitHub's word). */
  readonly status: string;
  /** success | failure | cancelled | ... once completed, else null. */
  readonly conclusion: string | null;
  readonly url: string;
  readonly sha: string;
  readonly branch: string | null;
  readonly createdAt: string;
}

export interface CreateRepositoryRequest {
  readonly name: string;
  readonly description?: string;
}

export interface RepositoryInfo {
  /** Immutable numeric ID (used in the OIDC trust policy). */
  readonly id: number;
  /** Immutable numeric ID of the owning org (also in the OIDC trust policy). */
  readonly ownerId: number;
  readonly name: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly htmlUrl: string;
}

export interface CommitFilesRequest {
  readonly repo: string;
  readonly branch: string;
  readonly message: string;
  readonly mode?: 'replace' | 'merge';
  /** Repo-relative paths to contents. */
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export interface CommitInfo {
  readonly sha: string;
}

export type RepositoryErrorReason =
  | 'already_exists'
  | 'not_found'
  | 'forbidden' // missing permission or SSO/org policy
  | 'rate_limited'
  | 'upstream'; // anything else, including timeouts

/** Messages never include tokens or request bodies. */
export class RepositoryHostError extends Error {
  readonly reason: RepositoryErrorReason;
  constructor(reason: RepositoryErrorReason, message: string) {
    super(message);
    this.name = 'RepositoryHostError';
    this.reason = reason;
  }
}
