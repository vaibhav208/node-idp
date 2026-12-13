import type { ApplyRun } from '@idp/contracts';
import { InfrastructureError, RepositoryHostError } from '@idp/domain';
import type { InfrastructureRunner, RepositoryHost } from '@idp/domain';
import type { Logger } from '@idp/logger';
import { generateWorkflow, roleVariable } from '@idp/pipeline-engine';
import type { ApplyStore, ApplyTarget } from './store.ts';

export interface ApplyServiceOptions {
  /** True while something else (deleting the app) makes an apply unsafe. */
  readonly blocked?: (app: string) => boolean;
  readonly store: ApplyStore;
  readonly runner: InfrastructureRunner;
  readonly host: RepositoryHost;
  readonly logger: Logger;
  readonly region: string;
  readonly artifactsBucket: string;
  readonly documentPrefix: string;
  /** owner/name of the platform repo (the reusable workflow lives there). */
  readonly platformRepo: string;
  /** Pause between steps in tests. */
  readonly now?: () => Date;
}

export const WORKFLOW_PATH = '.github/workflows/deploy.yml';

type Step = ApplyRun['steps'][number];
const STEPS: readonly { id: string; title: string }[] = [
  { id: 'deploy-access', title: 'Create the deploy role (OIDC) for this environment' },
  { id: 'route', title: 'Route /<app>/ on the load balancer' },
  { id: 'github', title: 'Set the GitHub environment and repository variables' },
  { id: 'workflow', title: 'Push the pipeline workflow (starts the first run)' },
];

/** `dev` first, then the rest alphabetically: the order environments are promoted in. */
const promotionOrder = (a: string, b: string) =>
  a === 'dev' ? -1 : b === 'dev' ? 1 : a.localeCompare(b);

export function createApplyService(options: ApplyServiceOptions) {
  const { store, runner, host, logger } = options;
  const now = options.now ?? (() => new Date());
  const runs = new Map<string, ApplyRun>();
  const active = new Set<Promise<void>>();
  const key = (app: string, env: string) => `${app}/${env}`;

  async function execute(
    target: ApplyTarget,
    steps: Step[],
    set: (i: number, s: Partial<Step>) => void,
  ) {
    const { app, repository, environment, spec, server } = target;

    set(0, { status: 'running' });
    const access = await runner.apply({
      stack: 'app-deploy-access',
      instance: `${app.name}-${environment}`,
      vars: {
        app: app.name,
        environment,
        server: server.name,
        github_repo: repository.name,
        github_repo_id: repository.id,
        github_org_id: repository.ownerId,
      },
    });
    const roleArn = access.role_arn;
    if (!roleArn)
      throw new InfrastructureError('failed', 'the deploy role stack returned no role ARN');
    set(0, { status: 'done', detail: roleArn });

    if (server.placement === 'private_alb') {
      set(1, { status: 'running' });
      const route = await runner.apply({
        stack: 'app-route',
        instance: app.name,
        vars: { server: server.name, priority: 100 + app.rank },
      });
      if (route.url) await store.setUrl(app.name, environment, route.url);
      set(1, { status: 'done', ...(route.url ? { detail: route.url } : {}) });
    } else {
      set(1, { status: 'skipped', detail: 'public-IP servers are reached directly' });
    }

    set(2, { status: 'running' });
    await host.ensureEnvironment(repository.name, environment);
    await host.setVariables(repository.name, {
      IDP_AWS_REGION: options.region,
      IDP_ARTIFACTS_BUCKET: options.artifactsBucket,
      IDP_DOCUMENT_PREFIX: options.documentPrefix,
      [roleVariable(environment)]: roleArn,
    });
    // Variables and secrets the user added (optional) reach the build job by name.
    const vars = await host.listVariables(repository.name);
    // Secrets are optional. Without the GitHub App's Secrets permission there can be none:
    // carry on without them rather than blocking every deploy.
    const secretNames = await host.listSecretNames(repository.name).catch((error: unknown) => {
      if (error instanceof RepositoryHostError && error.reason === 'forbidden') {
        logger.warn(
          { app: app.name },
          'cannot list secrets (GitHub App lacks the Secrets permission)',
        );
        return [] as readonly string[];
      }
      throw error;
    });
    const own = (n: string) => !n.startsWith('IDP_') && !n.startsWith('GITHUB_');
    const buildEnv = [
      ...vars.filter((v) => own(v.name)).map((v) => ({ name: v.name, kind: 'variable' as const })),
      ...secretNames.filter(own).map((name) => ({ name, kind: 'secret' as const })),
    ].filter((e, i, all) => all.findIndex((x) => x.name === e.name) === i);
    set(2, { status: 'done' });

    set(3, { status: 'running' });
    const targets = [...target.environments]
      .sort((a, b) => promotionOrder(a.name, b.name))
      .map((e) => ({
        environment: e.name,
        server: e.spec.server,
        port: e.spec.port,
        memoryMb: e.spec.memoryMb,
      }));
    const workflow = generateWorkflow({
      app: app.name,
      steps: spec.pipeline,
      targets,
      platformRepo: options.platformRepo,
      modulesRef: spec.modulesRef,
      buildEnv,
    });
    const commit = await host.commitFiles({
      repo: repository.name,
      branch: repository.defaultBranch,
      message: `IDP: pipeline for ${environment}`,
      mode: 'merge',
      files: new Map([[WORKFLOW_PATH, new TextEncoder().encode(workflow)]]),
    });
    set(3, { status: 'done', detail: commit.sha.slice(0, 7) });
  }

  return {
    /** Start Apply in the background. 'running' if one is already in progress for this environment. */
    async start(
      app: string,
      env: string,
      actorId: string,
      correlationId: string,
    ): Promise<ApplyRun | 'running' | 'blocked' | 'not_found' | 'server_not_ready'> {
      const k = key(app, env);
      if (runs.get(k)?.state === 'running') return 'running';
      if (options.blocked?.(app)) return 'blocked';
      const target = await store.load(app, env);
      if (!target) return 'not_found';
      if (target.server.status !== 'ready') return 'server_not_ready';

      const run: ApplyRun = {
        state: 'running',
        startedAt: now().toISOString(),
        steps: STEPS.map((s) => ({ ...s, status: 'pending' as const })),
        actionsUrl: `https://github.com/${target.repository.owner}/${target.repository.name}/actions`,
      };
      runs.set(k, run);
      await store.record({
        action: 'app.apply_started',
        app,
        environment: env,
        actorId,
        correlationId,
      });

      const job = (async () => {
        const steps = run.steps.map((s) => ({ ...s }));
        const publish = (state: ApplyRun['state'], error?: string) =>
          runs.set(k, {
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
          await execute(target, steps, set);
          publish('succeeded');
          await store.record({
            action: 'app.apply_succeeded',
            app,
            environment: env,
            actorId,
            correlationId,
          });
          logger.info({ app, environment: env }, 'apply succeeded');
        } catch (error) {
          const message = (error instanceof Error ? error.message : 'unknown error').slice(0, 400);
          const failing = steps.findIndex((s) => s.status === 'running');
          if (failing >= 0)
            Object.assign(steps[failing] ?? {}, { status: 'failed', detail: message });
          publish('failed', message);
          logger.error({ app, environment: env, err: error }, 'apply failed');
          await store.record({
            action: 'app.apply_failed',
            app,
            environment: env,
            actorId,
            correlationId,
            error: message,
          });
        }
      })().catch((error: unknown) => {
        logger.error({ app, environment: env, err: error }, 'could not record apply result');
      });
      active.add(job);
      void job.finally(() => active.delete(job));
      return run;
    },

    /** True while any environment of the app is being applied. */
    isApplying(app: string): boolean {
      return [...runs].some(([k, r]) => k.startsWith(`${app}/`) && r.state === 'running');
    },
    get(app: string, env: string): ApplyRun | null {
      return runs.get(key(app, env)) ?? null;
    },

    async idle(): Promise<void> {
      while (active.size > 0) await Promise.allSettled([...active]);
    },
  };
}
export type ApplyService = ReturnType<typeof createApplyService>;
