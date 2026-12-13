import { stringify } from 'yaml';
import type { ResolvedStep } from './resolve.ts';

export interface DeployTarget {
  /** GitHub environment and IDP environment name, e.g. dev. */
  readonly environment: string;
  /** Server name (idp:server tag). */
  readonly server: string;
  readonly port: number;
  readonly memoryMb: number;
}

export interface WorkflowInput {
  readonly app: string;
  /** Steps from resolvePipeline. */
  readonly steps: readonly ResolvedStep[];
  /** Deployed in the order given: each waits for the one before (dev, then prod). */
  readonly targets: readonly DeployTarget[];
  /** Where the modules and node-deploy.yml live, e.g. vaibhav208/node-idp. */
  readonly platformRepo: string;
  /** Release tag of the modules, e.g. modules-v0.2.0. */
  readonly modulesRef: string;
  /**
   * Repo variables and secrets the user added; the build job gets each as an
   * environment variable of the same name. Only names appear here, never values.
   */
  readonly buildEnv?: readonly { readonly name: string; readonly kind: 'variable' | 'secret' }[];
}

const PATTERNS = {
  app: /^[a-z0-9-]{3,40}$/,
  environment: /^[a-z][a-z0-9-]{1,19}$/,
  server: /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/,
  platformRepo: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/,
  modulesRef: /^modules-v\d+\.\d+\.\d+$/,
  envName: /^[A-Z][A-Z0-9_]{0,63}$/,
} as const;

/** Every problem with the values that end up in the workflow, without echoing them. */
export function workflowInputProblems(input: WorkflowInput): string[] {
  const problems: string[] = [];
  const bad = (name: string) => problems.push(`${name} has an invalid format`);
  if (!PATTERNS.app.test(input.app)) bad('app');
  if (!PATTERNS.platformRepo.test(input.platformRepo)) bad('platformRepo');
  if (!PATTERNS.modulesRef.test(input.modulesRef)) bad('modulesRef');
  const names = new Set<string>();
  for (const [i, e] of (input.buildEnv ?? []).entries()) {
    const reserved = e.name.startsWith('GITHUB_') || e.name.startsWith('IDP_');
    if (!PATTERNS.envName.test(e.name) || reserved) bad(`buildEnv[${String(i)}].name`);
    if (names.has(e.name)) problems.push(`buildEnv[${String(i)}].name is used twice`);
    names.add(e.name);
  }
  if (input.targets.length === 0) problems.push('at least one deploy target is needed');
  const seen = new Set<string>();
  for (const [i, t] of input.targets.entries()) {
    const label = `targets[${String(i)}]`;
    if (!PATTERNS.environment.test(t.environment)) bad(`${label}.environment`);
    if (seen.has(t.environment)) problems.push(`${label}.environment is used twice`);
    seen.add(t.environment);
    if (!PATTERNS.server.test(t.server)) bad(`${label}.server`);
    if (!Number.isInteger(t.port) || t.port < 1024 || t.port > 65535) bad(`${label}.port`);
    if (!Number.isInteger(t.memoryMb) || t.memoryMb < 1) bad(`${label}.memoryMb`);
  }
  return problems;
}

/** `dev-eu` becomes `DEV_EU`, the suffix of the repo variable that holds the environment's role ARN. */
export const roleVariable = (environment: string): string =>
  `IDP_DEPLOY_ROLE_ARN_${environment.toUpperCase().replaceAll('-', '_')}`;

/**
 * Render the app's workflow: one build job that is only module steps, then one
 * call to the shared node-deploy.yml per environment. No pipeline code of its
 * own (D28). Throws if any input value is malformed.
 */
export function generateWorkflow(input: WorkflowInput): string {
  const problems = workflowInputProblems(input);
  if (problems.length > 0) throw new Error(`invalid workflow input: ${problems.join('; ')}`);

  const buildSteps = input.steps.map((step) => {
    const entry: Record<string, unknown> = {
      uses: `${input.platformRepo}/pipeline-modules/${step.id}@${input.modulesRef}`,
    };
    const withValues = Object.entries(step.params);
    // Action inputs are strings in GitHub Actions; keep them as such.
    if (withValues.length > 0)
      entry.with = Object.fromEntries(withValues.map(([k, v]) => [k, String(v)]));
    return entry;
  });

  // Values stay in GitHub: the workflow only refers to them by name.
  const buildEnv = Object.fromEntries(
    (input.buildEnv ?? []).map((e) => [
      e.name,
      e.kind === 'secret' ? `\${{ secrets.${e.name} }}` : `\${{ vars.${e.name} }}`,
    ]),
  );
  const jobs: Record<string, unknown> = {
    build: {
      'runs-on': 'ubuntu-24.04',
      'timeout-minutes': 10,
      permissions: { contents: 'read' },
      ...(Object.keys(buildEnv).length > 0 ? { env: buildEnv } : {}),
      steps: buildSteps,
    },
  };
  let previous = 'build';
  for (const target of input.targets) {
    const job = `deploy-${target.environment}`;
    jobs[job] = {
      needs: previous,
      permissions: { 'id-token': 'write', contents: 'read' },
      uses: `${input.platformRepo}/.github/workflows/node-deploy.yml@${input.modulesRef}`,
      with: {
        app: input.app,
        environment: target.environment,
        server: target.server,
        port: target.port,
        memory_mb: target.memoryMb,
        aws_region: '${{ vars.IDP_AWS_REGION }}',
        aws_role_arn: `\${{ vars.${roleVariable(target.environment)} }}`,
        artifacts_bucket: '${{ vars.IDP_ARTIFACTS_BUCKET }}',
        document_prefix: '${{ vars.IDP_DOCUMENT_PREFIX }}',
      },
    };
    previous = job;
  }

  const workflow = {
    name: 'deploy',
    on: { push: { branches: ['main'] }, workflow_dispatch: null },
    permissions: {},
    concurrency: { group: 'deploy-${{ github.ref }}', 'cancel-in-progress': false },
    jobs,
  };
  const header =
    '# Generated by the IDP from the modules you arranged. Do not edit by hand:\n' +
    '# change the pipeline in the IDP and apply again. Settings are repo variables set by the IDP.\n';
  return header + stringify(workflow, { lineWidth: 0 });
}
