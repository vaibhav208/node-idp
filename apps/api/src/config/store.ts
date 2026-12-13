export interface ConfigStore {
  /** The GitHub repo name of an app; null if there is no such app. */
  repoOf(app: string): Promise<string | null>;
  /** Audit trail. Names only: never a value. */
  record(event: {
    action: 'app.config_changed';
    app: string;
    actorId: string;
    correlationId: string;
    data: { variables: string[]; secrets: string[]; removed: string[]; scope?: string };
  }): Promise<void>;
}
