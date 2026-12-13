export interface NewApp {
  readonly actorId: string;
  readonly name: string;
  readonly correlationId: string;
  readonly repository: {
    readonly id: number;
    readonly owner: string;
    readonly ownerId: number;
    readonly name: string;
    readonly defaultBranch: string;
  };
}

export interface StoredApp {
  readonly name: string;
  readonly githubOwner: string;
  readonly githubRepo: string;
  readonly createdAt: Date;
  readonly environments: readonly string[];
  readonly url: string | null;
}

/** Persistence for applications and their repositories. */
export interface AppStore {
  exists(name: string): Promise<boolean>;
  /** All apps, newest first. */
  list(): Promise<StoredApp[]>;
  /** One transaction: application, repository and the `app.created` audit event. 'exists' if the name was taken meanwhile. */
  create(app: NewApp): Promise<{ id: string } | 'exists'>;
}
