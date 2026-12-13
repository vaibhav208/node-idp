import type { EnvironmentSpec, ServerSummary } from '@idp/contracts';

export interface SaveRevision {
  readonly appName: string;
  readonly environment: string;
  readonly serverName: string;
  readonly spec: EnvironmentSpec;
  readonly actorId: string;
  readonly correlationId: string;
}

export type SaveResult =
  | { readonly status: 'saved'; readonly revision: number }
  | { readonly status: 'no_app' | 'no_server' | 'port_taken' | 'path_taken' };

export interface StoredRevision {
  readonly revision: number;
  readonly spec: EnvironmentSpec;
}

/** Persistence for environments and their numbered spec revisions. */
export interface DeployStore {
  /**
   * One transaction: create or update the environment (server, port, memory, path),
   * add the next revision, and record `app.spec_saved`.
   */
  save(input: SaveRevision): Promise<SaveResult>;
  /** Servers apps can be placed on (not deleted ones), by name. */
  servers(): Promise<ServerSummary[]>;
  /** The newest revision, or null if the app or environment is unknown. */
  latest(appName: string, environment: string): Promise<StoredRevision | null>;
}
