/** What operating on a running app needs to know. */
export interface OperateTarget {
  readonly server: { readonly name: string; readonly status: string };
  readonly url: string | null;
}

export interface OperateStore {
  /** null if the app, environment or its server is unknown. */
  load(app: string, environment: string): Promise<OperateTarget | null>;
  record(event: {
    action: 'app.rolled_back' | 'app.rollback_failed';
    app: string;
    environment: string;
    actorId: string;
    correlationId: string;
    toSha: string;
    error?: string;
  }): Promise<void>;
}
