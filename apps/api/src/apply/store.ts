import type { EnvironmentSpec } from '@idp/contracts';

/** Everything Apply needs to know, read in one go. */
export interface ApplyTarget {
  readonly app: {
    readonly name: string;
    /** 0-based order of creation; picks the ALB rule priority. */ readonly rank: number;
  };
  readonly repository: {
    readonly owner: string;
    readonly ownerId: number;
    readonly name: string;
    readonly id: number;
    readonly defaultBranch: string;
  };
  readonly environment: string;
  readonly spec: EnvironmentSpec;
  readonly server: {
    readonly name: string;
    readonly placement: 'private_alb' | 'public_ip';
    readonly status: string;
  };
  /** Every environment of the app that has a saved spec (this one included). */
  readonly environments: readonly { readonly name: string; readonly spec: EnvironmentSpec }[];
}

export interface ApplyStore {
  /** null if the app, environment or its server is unknown. */
  load(app: string, environment: string): Promise<ApplyTarget | null>;
  /** Remember where the app answers (shown in the apps list). */
  setUrl(app: string, environment: string, url: string): Promise<void>;
  /** Audit trail: `app.apply_started`, `app.apply_succeeded` or `app.apply_failed`. */
  record(event: {
    action: 'app.apply_started' | 'app.apply_succeeded' | 'app.apply_failed';
    app: string;
    environment: string;
    actorId: string;
    correlationId: string;
    error?: string;
  }): Promise<void>;
}
