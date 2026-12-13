/**
 * Port: the place app code lives (GitHub). Implementations authenticate
 * themselves; callers never handle tokens.
 */
export interface RepositoryHost {
  /** Create a new public repo in the platform's org, with an initial commit so it can be pushed to. */
  createRepository(request: CreateRepositoryRequest): Promise<RepositoryInfo>;
  /** Replace the branch content with `files` in one commit. */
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
