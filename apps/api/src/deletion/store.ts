import type { EnvironmentSpec } from '@idp/contracts';

/** Everything deleting an app needs to know (and to put in the backup), read in one go. */
export interface DeletionTarget {
  readonly app: { readonly id: string; readonly name: string; readonly createdAt: Date };
  readonly repository: {
    readonly owner: string;
    readonly ownerId: number;
    readonly name: string;
    readonly id: number;
    readonly defaultBranch: string;
  };
  readonly environments: readonly {
    readonly name: string;
    readonly port: number;
    readonly memoryMb: number;
    readonly deployPath: string;
    /** null if the server row is gone. */
    readonly server: {
      readonly name: string;
      readonly placement: 'private_alb' | 'public_ip';
      readonly status: string;
    } | null;
    /** Every saved revision, oldest first. */
    readonly revisions: readonly {
      readonly revision: number;
      readonly createdAt: Date;
      readonly spec: EnvironmentSpec;
    }[];
  }[];
}

export interface DeletionStore {
  /** null if there is no such app. */
  load(app: string): Promise<DeletionTarget | null>;
  /** Audit trail for the run. */
  record(event: {
    action: 'app.deletion_started' | 'app.deletion_failed';
    app: string;
    actorId: string;
    correlationId: string;
    error?: string;
  }): Promise<void>;
  /** Last step: remove the app's rows and write `app.deleted` (with the backup location) in one transaction. */
  remove(input: {
    readonly app: string;
    readonly actorId: string;
    readonly correlationId: string;
    readonly backup: { readonly location: string; readonly expiresAt: string } | null;
  }): Promise<void>;
}
