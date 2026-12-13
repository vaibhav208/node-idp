import type { ApplyRun } from '@idp/contracts';
import { RepositoryHostError } from '@idp/domain';
import type { InfrastructureRunner, RepositoryHost } from '@idp/domain';
import type { Logger } from '@idp/logger';
import type { DeletionStore, DeletionTarget } from './store.ts';

/** Runs an IDP SSM document on a server (by its idp:server tag). */
export type RemoteDocument = (
  server: string,
  document: string,
  parameters: Readonly<Record<string, string>>,
) => Promise<void>;

/** Stores backup files (name => bytes) and says where they went. */
export type BackupWriter = (
  app: string,
  files: ReadonlyMap<string, Uint8Array>,
) => Promise<{ readonly location: string }>;

export interface DeletionServiceOptions {
  /** True while an apply is running on the app (deleting then would race it). */
  readonly blocked?: (app: string) => boolean;
  readonly store: DeletionStore;
  readonly runner: InfrastructureRunner;
  readonly host: RepositoryHost;
  readonly remote: RemoteDocument;
  readonly writeBackup: BackupWriter;
  /** Runtime settings in Parameter Store; optional so the service works without AWS. */
  readonly runtime?: {
    list(
      app: string,
      env: string,
    ): Promise<readonly { name: string; secret: boolean; value: string | null }[]>;
    removeApp(app: string): Promise<void>;
  };
  readonly logger: Logger;
  /** How long backups are kept (the bucket's lifecycle enforces it; this is what we report). */
  readonly retentionDays: number;
  /** Largest code archive we will back up. */
  readonly maxArchiveBytes?: number;
  readonly now?: () => Date;
}

type Step = ApplyRun['steps'][number];
const STEPS: readonly { id: string; title: string }[] = [
  { id: 'backup', title: 'Back up the code and configuration' },
  { id: 'servers', title: 'Remove the app from its servers' },
  { id: 'infrastructure', title: 'Remove the deploy role and load balancer route' },
  { id: 'repository', title: 'Delete the GitHub repository' },
  { id: 'database', title: 'Remove the app from the platform' },
];

const RESTORE_NOTES = `Backup of an app deleted from the IDP.

code.tar.gz   the repository's code at deletion time (git history is not included).
config.json   the app's environments (server, port, memory), every saved pipeline
              revision, the repository's variables with their values, and the NAMES of
              its secrets. Secret values cannot be read back from GitHub, so they are not
              here: set them again if you restore.

To restore: create a new app in the IDP from a ZIP of code.tar.gz's contents, then
re-enter the pipeline and settings from config.json. This backup is deleted
automatically after the retention period.
`;

export function createDeletionService(options: DeletionServiceOptions) {
  const { store, runner, host, logger } = options;
  const now = options.now ?? (() => new Date());
  const maxArchive = options.maxArchiveBytes ?? 200 * 1024 * 1024;
  const runs = new Map<string, ApplyRun>();
  const active = new Set<Promise<void>>();
  const enc = new TextEncoder();

  async function backup(
    target: DeletionTarget,
  ): Promise<{ location: string; expiresAt: string } | null> {
    const { repository } = target;
    let archive: Uint8Array;
    try {
      archive = await host.downloadArchive(repository.name, repository.defaultBranch, maxArchive);
    } catch (error) {
      // A repo that is already gone was backed up by an earlier, interrupted attempt.
      if (error instanceof RepositoryHostError && error.reason === 'not_found') return null;
      throw error;
    }
    const [variables, secretNames] = await Promise.all([
      host.listVariables(repository.name),
      host.listSecretNames(repository.name).catch((error: unknown) => {
        if (error instanceof RepositoryHostError && error.reason === 'forbidden')
          return [] as string[];
        throw error;
      }),
    ]);
    const runtimeSettings: Record<
      string,
      { name: string; secret: boolean; value: string | null }[]
    > = {};
    if (options.runtime) {
      for (const e of target.environments) {
        // Secret values are never read back, so only their names are kept.
        runtimeSettings[e.name] = [...(await options.runtime.list(target.app.name, e.name))];
      }
    }
    const deletedAt = now();
    const expiresAt = new Date(
      deletedAt.getTime() + options.retentionDays * 86_400_000,
    ).toISOString();
    const config = {
      app: target.app.name,
      createdAt: target.app.createdAt.toISOString(),
      deletedAt: deletedAt.toISOString(),
      expiresAt,
      repository: {
        owner: repository.owner,
        name: repository.name,
        defaultBranch: repository.defaultBranch,
      },
      environments: target.environments.map((e) => ({
        name: e.name,
        server: e.server?.name ?? null,
        port: e.port,
        memoryMb: e.memoryMb,
        deployPath: e.deployPath,
        revisions: e.revisions.map((r) => ({
          revision: r.revision,
          createdAt: r.createdAt.toISOString(),
          spec: r.spec,
        })),
      })),
      variables,
      secretNames,
      runtimeSettings,
    };
    const { location } = await options.writeBackup(
      target.app.name,
      new Map<string, Uint8Array>([
        ['code.tar.gz', archive],
        ['config.json', enc.encode(`${JSON.stringify(config, null, 2)}\n`)],
        ['RESTORE.txt', enc.encode(RESTORE_NOTES)],
      ]),
    );
    return { location, expiresAt };
  }

  async function execute(
    target: DeletionTarget,
    actorId: string,
    correlationId: string,
    set: (i: number, s: Partial<Step>) => void,
  ) {
    const name = target.app.name;

    // 1. Backup first: if it fails nothing has been touched.
    set(0, { status: 'running' });
    const saved = await backup(target);
    set(
      0,
      saved
        ? { status: 'done', detail: saved.location }
        : { status: 'skipped', detail: 'repository already gone; backed up earlier' },
    );

    // 2. Servers: stop it, drop its route and files. Servers that are gone or not ready are skipped.
    set(1, { status: 'running' });
    const servers = new Set<string>();
    for (const e of target.environments) {
      if (e.server?.status === 'ready') servers.add(e.server.name);
    }
    for (const server of servers) await options.remote(server, 'RemoveApp', { AppName: name });
    set(
      1,
      servers.size > 0
        ? { status: 'done', detail: [...servers].join(', ') }
        : { status: 'skipped', detail: 'no ready server runs it' },
    );

    // 3. Infrastructure: the load balancer route (one per app) and each environment's deploy role.
    set(2, { status: 'running' });
    const routed = target.environments.find((e) => e.server?.placement === 'private_alb');
    if (routed?.server) {
      await runner.destroy({
        stack: 'app-route',
        instance: name,
        vars: { server: routed.server.name, priority: 100 },
      });
    }
    for (const e of target.environments) {
      await runner.destroy({
        stack: 'app-deploy-access',
        instance: `${name}-${e.name}`,
        vars: {
          app: name,
          environment: e.name,
          server: e.server?.name ?? 'unknown-server',
          github_repo: target.repository.name,
          github_repo_id: target.repository.id,
          github_org_id: target.repository.ownerId,
        },
      });
    }
    await options.runtime?.removeApp(name);
    set(2, { status: 'done' });

    // 4. The repository (already gone = fine, so a retry can finish).
    set(3, { status: 'running' });
    try {
      await host.deleteRepository(target.repository.name);
      set(3, { status: 'done' });
    } catch (error) {
      if (!(error instanceof RepositoryHostError && error.reason === 'not_found')) throw error;
      set(3, { status: 'skipped', detail: 'already deleted' });
    }

    // 5. Last: forget the app. Until here a failed run can simply be retried.
    set(4, { status: 'running' });
    await store.remove({ app: name, actorId, correlationId, backup: saved });
    set(4, { status: 'done' });
  }

  return {
    /** Start deleting in the background. */
    async start(
      app: string,
      actorId: string,
      correlationId: string,
    ): Promise<ApplyRun | 'running' | 'blocked' | 'not_found'> {
      if (runs.get(app)?.state === 'running') return 'running';
      if (options.blocked?.(app)) return 'blocked';
      const target = await store.load(app);
      if (!target) return 'not_found';

      const run: ApplyRun = {
        state: 'running',
        startedAt: now().toISOString(),
        steps: STEPS.map((s) => ({ ...s, status: 'pending' as const })),
      };
      runs.set(app, run);
      await store.record({ action: 'app.deletion_started', app, actorId, correlationId });

      const job = (async () => {
        const steps = run.steps.map((s) => ({ ...s }));
        const publish = (state: ApplyRun['state'], error?: string) =>
          runs.set(app, {
            ...run,
            state,
            steps: steps.map((s) => ({ ...s })),
            ...(error ? { error } : {}),
          });
        const set = (i: number, patch: Partial<Step>) => {
          const current = steps[i];
          if (current) Object.assign(current, patch);
          publish('running');
        };
        try {
          await execute(target, actorId, correlationId, set);
          publish('succeeded');
          logger.info({ app }, 'app deleted');
        } catch (error) {
          const message = (error instanceof Error ? error.message : 'unknown error').slice(0, 400);
          const failing = steps.findIndex((s) => s.status === 'running');
          if (failing >= 0)
            Object.assign(steps[failing] ?? {}, { status: 'failed', detail: message });
          publish('failed', message);
          logger.error({ app, err: error }, 'app deletion failed');
          await store.record({
            action: 'app.deletion_failed',
            app,
            actorId,
            correlationId,
            error: message,
          });
        }
      })().catch((error: unknown) => {
        logger.error({ app, err: error }, 'could not record deletion result');
      });
      active.add(job);
      void job.finally(() => active.delete(job));
      return run;
    },

    isDeleting(app: string): boolean {
      return runs.get(app)?.state === 'running';
    },
    get(app: string): ApplyRun | null {
      return runs.get(app) ?? null;
    },

    async idle(): Promise<void> {
      while (active.size > 0) await Promise.allSettled([...active]);
    },
  };
}
export type DeletionService = ReturnType<typeof createDeletionService>;
