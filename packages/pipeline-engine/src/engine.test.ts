import { buildCatalog } from '@idp/pipeline-catalog';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { generateWorkflow, roleVariable, workflowInputProblems } from './generate.ts';
import type { WorkflowInput } from './generate.ts';
import { resolvePipeline } from './resolve.ts';
import type { ResolvedStep } from './resolve.ts';

const m = (id: string, stage: string, extra: Record<string, unknown> = {}) => ({
  source: id,
  manifest: { id, name: id, description: id, stage, ...extra },
});
const catalog = buildCatalog([
  m('setup-node', 'setup', {
    params: {
      'node-version': { type: 'string', description: 'v', default: '24', options: ['22', '24'] },
    },
  }),
  m('install-deps', 'install', { requires: ['setup-node'] }),
  m('lint', 'quality', { requires: ['install-deps'] }),
  m('test', 'quality', {
    requires: ['install-deps'],
    params: { retries: { type: 'number', description: 'r', default: 0, min: 0, max: 3 } },
  }),
  m('upload-artifact', 'package', { requires: ['setup-node'] }),
]);

const ids = (r: ReturnType<typeof resolvePipeline>) =>
  r.ok ? r.steps.map((s) => s.id) : r.problems;
const problems = (r: ReturnType<typeof resolvePipeline>) => (r.ok ? [] : r.problems.join('\n'));

describe('resolvePipeline', () => {
  it('orders by stage whatever the order given, keeping the given order inside a stage', () => {
    const r = resolvePipeline(catalog, [
      { id: 'upload-artifact' },
      { id: 'test' },
      { id: 'lint' },
      { id: 'install-deps' },
      { id: 'setup-node' },
    ]);
    expect(ids(r)).toEqual(['setup-node', 'install-deps', 'test', 'lint', 'upload-artifact']);
  });

  it('fills in defaults and accepts valid values', () => {
    const r = resolvePipeline(catalog, [
      { id: 'setup-node', params: { 'node-version': '22' } },
      { id: 'install-deps' },
      { id: 'test' },
      { id: 'upload-artifact' },
    ]);
    expect(r.ok && r.steps.map((s) => s.params)).toEqual([
      { 'node-version': '22' },
      {},
      { retries: 0 },
      {},
    ]);
  });

  it('reports all problems at once, never echoing bad values', () => {
    const r = resolvePipeline(catalog, [
      { id: 'setup-node', params: { 'node-version': 'x; rm -rf /', extra: 1 } },
      { id: 'setup-node' },
      { id: 'nope' },
      { id: 'lint' },
      { id: 'test', params: { retries: 9 } },
    ]);
    const text = problems(r);
    expect(text).toContain('setup-node.node-version: must be one of the allowed options');
    expect(text).toContain('unknown parameter "extra"');
    expect(text).toContain('setup-node: can be added only once');
    expect(text).toContain('module #3: unknown module');
    expect(text).toContain('lint: needs "install-deps"');
    expect(text).toContain('test.retries: must be at most 3');
    expect(text).toContain('needs a package module');
    expect(text).not.toContain('rm -rf');
  });

  it('rejects wrong types and non-finite numbers', () => {
    const text = problems(
      resolvePipeline(catalog, [
        { id: 'setup-node', params: { 'node-version': 24 } },
        { id: 'install-deps' },
        { id: 'test', params: { retries: Number.NaN } },
        { id: 'upload-artifact' },
      ]),
    );
    expect(text).toContain('node-version: must be a string');
    expect(text).toContain('retries: must be a finite number');
  });

  it('treats inherited property names as unknown parameters', () => {
    const text = problems(
      resolvePipeline(catalog, [
        { id: 'setup-node', params: { constructor: 'x' } },
        { id: 'install-deps' },
        { id: 'upload-artifact' },
      ]),
    );
    expect(text).toContain('unknown parameter "constructor"');
  });
});

const steps: ResolvedStep[] = [
  { id: 'setup-node', params: { 'node-version': '24' } },
  { id: 'install-deps', params: {} },
  { id: 'upload-artifact', params: {} },
];
const input: WorkflowInput = {
  app: 'hello',
  steps,
  targets: [
    { environment: 'dev', server: 'web-1', port: 3001, memoryMb: 128 },
    { environment: 'prod-eu', server: 'web-2', port: 3001, memoryMb: 256 },
  ],
  platformRepo: 'vaibhav208/node-idp',
  modulesRef: 'modules-v0.2.0',
};
interface Doc {
  jobs: Record<string, Record<string, unknown>>;
  permissions: unknown;
}
const doc = (i: WorkflowInput) => parse(generateWorkflow(i)) as Doc;

describe('generateWorkflow', () => {
  it('builds with module steps, then chains one reusable-workflow call per environment', () => {
    const { jobs } = doc(input);
    expect(Object.keys(jobs)).toEqual(['build', 'deploy-dev', 'deploy-prod-eu']);
    expect((jobs.build?.steps as { uses: string; with?: unknown }[]).map((s) => s.uses)).toEqual([
      'vaibhav208/node-idp/pipeline-modules/setup-node@modules-v0.2.0',
      'vaibhav208/node-idp/pipeline-modules/install-deps@modules-v0.2.0',
      'vaibhav208/node-idp/pipeline-modules/upload-artifact@modules-v0.2.0',
    ]);
    expect(jobs['deploy-dev']).toMatchObject({
      needs: 'build',
      uses: 'vaibhav208/node-idp/.github/workflows/node-deploy.yml@modules-v0.2.0',
      with: { app: 'hello', environment: 'dev', server: 'web-1', port: 3001, memory_mb: 128 },
    });
    expect(jobs['deploy-prod-eu']).toMatchObject({
      needs: 'deploy-dev',
      with: { aws_role_arn: '${{ vars.IDP_DEPLOY_ROLE_ARN_PROD_EU }}' },
    });
  });

  it('starts with no permissions and gives jobs only what they need', () => {
    const { jobs, permissions } = doc(input);
    expect(permissions).toEqual({});
    expect(jobs.build?.permissions).toEqual({ contents: 'read' });
    expect(jobs['deploy-dev']?.permissions).toEqual({ 'id-token': 'write', contents: 'read' });
  });

  it('passes module params as strings and is deterministic', () => {
    const { jobs } = doc(input);
    expect((jobs.build?.steps as { with?: unknown }[])[0]?.with).toEqual({
      'node-version': '24',
    });
    expect(generateWorkflow(input)).toBe(generateWorkflow(input));
  });

  it.each([
    ['app', { app: 'Hello World' }],
    ['platformRepo', { platformRepo: 'a/b\nrun: evil' }],
    ['modulesRef', { modulesRef: 'main' }],
    [
      'targets[0].server',
      { targets: [{ environment: 'dev', server: 'x;y', port: 3001, memoryMb: 128 }] },
    ],
    [
      'targets[0].port',
      { targets: [{ environment: 'dev', server: 'web-1', port: 80, memoryMb: 128 }] },
    ],
    [
      'targets[0].environment',
      { targets: [{ environment: 'Dev', server: 'web-1', port: 3001, memoryMb: 128 }] },
    ],
    ['at least one deploy target', { targets: [] }],
  ])('refuses malformed input: %s', (expected, override) => {
    const bad = { ...input, ...override };
    expect(workflowInputProblems(bad).join()).toContain(expected);
    expect(() => generateWorkflow(bad)).toThrow(/invalid workflow input/);
  });

  it('refuses the same environment twice', () => {
    const [first] = input.targets;
    const twice = { ...input, targets: first ? [first, first] : [] };
    expect(workflowInputProblems(twice).join()).toContain('used twice');
  });

  it('gives the build job user variables and secrets by name, and refuses reserved or odd names', () => {
    const base = input;
    const withEnv = {
      ...base,
      buildEnv: [
        { name: 'LOG_LEVEL', kind: 'variable' as const },
        { name: 'API_KEY', kind: 'secret' as const },
      ],
    };
    const text = generateWorkflow(withEnv);
    expect(text).toContain('LOG_LEVEL: ${{ vars.LOG_LEVEL }}');
    expect(text).toContain('API_KEY: ${{ secrets.API_KEY }}');
    expect(generateWorkflow(base)).not.toContain('env:');
    for (const name of ['IDP_X', 'GITHUB_TOKEN', 'lower', 'A}} injected']) {
      const bad = { ...base, buildEnv: [{ name, kind: 'secret' as const }] };
      expect(workflowInputProblems(bad).join()).toContain('buildEnv[0].name');
      expect(() => generateWorkflow(bad)).toThrow(/invalid workflow input/);
    }
  });

  it('maps environment names to variable names', () => {
    expect(roleVariable('dev-eu')).toBe('IDP_DEPLOY_ROLE_ARN_DEV_EU');
  });
});
