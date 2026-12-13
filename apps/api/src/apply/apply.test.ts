import { InfrastructureError, RepositoryHostError } from '@idp/domain';
import type {
  CommitFilesRequest,
  InfrastructureRunner,
  RepositoryHost,
  StackRequest,
} from '@idp/domain';
import { createLogger } from '@idp/logger';
import { configHostStubs } from '../testing/host.ts';
import { describe, expect, it } from 'vitest';
import { createApplyService, WORKFLOW_PATH } from './service.ts';
import type { ApplyStore, ApplyTarget } from './store.ts';

const spec = (server: string, port: number) => ({
  server,
  port,
  memoryMb: 128,
  deployPath: '/var/www/idp/hello',
  modulesRef: 'modules-v0.2.0',
  pipeline: [{ id: 'setup-node', params: {} }],
});

function target(
  placement: 'private_alb' | 'public_ip' = 'private_alb',
  status = 'ready',
): ApplyTarget {
  return {
    app: { name: 'hello', rank: 3 },
    repository: {
      owner: 'node-idp-apps',
      ownerId: 42,
      name: 'hello',
      id: 7,
      defaultBranch: 'main',
    },
    environment: 'prod',
    spec: spec('web-1', 3001),
    server: { name: 'web-1', placement, status },
    environments: [
      { name: 'prod', spec: spec('web-1', 3001) },
      { name: 'dev', spec: spec('web-1', 3002) },
    ],
  };
}

function setup(
  opts: { target?: ApplyTarget | null; failStack?: string; blocked?: boolean } = {},
  hostOverrides: Partial<RepositoryHost> = {},
) {
  const calls: string[] = [];
  const stacks: StackRequest[] = [];
  const commits: CommitFilesRequest[] = [];
  const variables: Record<string, string>[] = [];
  const events: string[] = [];
  const urls: string[] = [];
  const runner: InfrastructureRunner = {
    apply: (r) => {
      calls.push(`stack:${r.stack}`);
      stacks.push(r);
      if (r.stack === opts.failStack)
        return Promise.reject(new InfrastructureError('failed', 'boom'));
      return Promise.resolve<Record<string, string>>(
        r.stack === 'app-deploy-access'
          ? { role_arn: 'arn:aws:iam::123456789012:role/idp/apps/r' }
          : { url: 'http://alb/hello/' },
      );
    },
    destroy: () => Promise.resolve(),
  };
  const host: RepositoryHost = {
    createRepository: () => Promise.reject(new Error('unused')),
    configureOidc: () => Promise.reject(new Error('unused')),
    commitFiles: (r) => {
      calls.push('commit');
      commits.push(r);
      return Promise.resolve({ sha: 'abcdef1234567' });
    },
    ensureEnvironment: () => {
      calls.push('env');
      return Promise.resolve();
    },
    ...configHostStubs,
    listVariables: () =>
      Promise.resolve([
        { name: 'IDP_AWS_REGION', value: 'ap-south-1' },
        { name: 'LOG_LEVEL', value: 'debug' },
      ]),
    listSecretNames: () => Promise.resolve(['DB_PASSWORD', 'IDP_X']),
    setVariables: (_repo, v) => {
      calls.push('vars');
      variables.push({ ...v });
      return Promise.resolve();
    },
    ...hostOverrides,
  };
  const store: ApplyStore = {
    load: () => Promise.resolve(opts.target === undefined ? target() : opts.target),
    setUrl: (app, env, url) => {
      urls.push(`${app}/${env}=${url}`);
      return Promise.resolve();
    },
    record: (e) => {
      events.push(e.action);
      return Promise.resolve();
    },
  };
  const service = createApplyService({
    blocked: () => opts.blocked === true,
    store,
    runner,
    host,
    logger: createLogger({ name: 'api', level: 'silent' }),
    region: 'ap-south-1',
    artifactsBucket: 'idp-artifacts-1-ap-south-1',
    documentPrefix: 'IDP',
    platformRepo: 'vaibhav208/node-idp',
  });
  return { service, calls, stacks, commits, variables, events, urls };
}

describe('apply service without the Secrets permission', () => {
  it('carries on without secrets when GitHub says forbidden, but fails on other errors', async () => {
    for (const [reason, state] of [
      ['forbidden', 'succeeded'],
      ['upstream', 'failed'],
    ] as const) {
      const t = setup(
        {},
        {
          listSecretNames: () =>
            Promise.reject(new RepositoryHostError(reason, 'GitHub GET failed')),
        },
      );
      await t.service.start('hello', 'prod', 'u1', 'c1');
      await t.service.idle();
      expect(t.service.get('hello', 'prod')?.state).toBe(state);
      if (state === 'succeeded') {
        const text = new TextDecoder().decode(t.commits[0]?.files.get(WORKFLOW_PATH));
        expect(text).not.toContain('secrets.');
      }
    }
  });
});

describe('apply service', () => {
  it('creates access and route, sets variables, then pushes the workflow last', async () => {
    const t = setup();
    const run = await t.service.start('hello', 'prod', 'u1', 'c1');
    expect(run).toMatchObject({ state: 'running' });
    await t.service.idle();
    expect(t.calls).toEqual([
      'stack:app-deploy-access',
      'stack:app-route',
      'env',
      'vars',
      'commit',
    ]);
    expect(t.stacks[0]).toMatchObject({
      instance: 'hello-prod',
      vars: { github_repo_id: 7, github_org_id: 42, server: 'web-1' },
    });
    expect(t.stacks[1]).toMatchObject({
      instance: 'hello',
      vars: { server: 'web-1', priority: 103 },
    });
    expect(t.variables[0]).toEqual({
      IDP_AWS_REGION: 'ap-south-1',
      IDP_ARTIFACTS_BUCKET: 'idp-artifacts-1-ap-south-1',
      IDP_DOCUMENT_PREFIX: 'IDP',
      IDP_DEPLOY_ROLE_ARN_PROD: 'arn:aws:iam::123456789012:role/idp/apps/r',
    });
    const commit = t.commits[0];
    expect(commit).toMatchObject({ repo: 'hello', branch: 'main', mode: 'merge' });
    const text = new TextDecoder().decode(commit?.files.get(WORKFLOW_PATH));
    expect(text.indexOf('environment: dev')).toBeGreaterThan(-1);
    expect(text.indexOf('environment: dev')).toBeLessThan(text.indexOf('environment: prod'));
    // User-added variables and secrets reach the build job by name only; platform ones don't.
    expect(text).toContain('DB_PASSWORD: ${{ secrets.DB_PASSWORD }}');
    expect(text).toContain('LOG_LEVEL: ${{ vars.LOG_LEVEL }}');
    expect(text).not.toMatch(/IDP_X|debug/);
    expect(t.service.get('hello', 'prod')).toMatchObject({ state: 'succeeded' });
    expect(t.events).toEqual(['app.apply_started', 'app.apply_succeeded']);
    expect(t.urls).toEqual(['hello/prod=http://alb/hello/']);
  });

  it('skips the route for public-IP servers', async () => {
    const t = setup({ target: target('public_ip') });
    await t.service.start('hello', 'prod', 'u1', 'c1');
    await t.service.idle();
    expect(t.calls).not.toContain('stack:app-route');
    expect(t.service.get('hello', 'prod')?.steps[1]?.status).toBe('skipped');
  });

  it('stops at the first failure, pushes nothing and records it', async () => {
    const t = setup({ failStack: 'app-route' });
    await t.service.start('hello', 'prod', 'u1', 'c1');
    await t.service.idle();
    const run = t.service.get('hello', 'prod');
    expect(run).toMatchObject({ state: 'failed', error: 'boom' });
    expect(run?.steps.map((s) => s.status)).toEqual(['done', 'failed', 'pending', 'pending']);
    expect(t.commits).toHaveLength(0);
    expect(t.events).toEqual(['app.apply_started', 'app.apply_failed']);
  });

  it('refuses a second run while one is in progress, allows a retry after failure', async () => {
    const t = setup();
    await t.service.start('hello', 'prod', 'u1', 'c1');
    expect(await t.service.start('hello', 'prod', 'u1', 'c2')).toBe('running');
    await t.service.idle();
    expect(await t.service.start('hello', 'prod', 'u1', 'c3')).toMatchObject({ state: 'running' });
    await t.service.idle();
  });

  it('does not start while the app is being deleted, and says when an apply is running', async () => {
    const blocked = setup({ blocked: true });
    expect(await blocked.service.start('hello', 'prod', 'u1', 'c1')).toBe('blocked');
    expect(blocked.calls).toEqual([]);
    const t = setup();
    expect(t.service.isApplying('hello')).toBe(false);
    await t.service.start('hello', 'prod', 'u1', 'c2');
    expect(t.service.isApplying('hello')).toBe(true);
    expect(t.service.isApplying('other')).toBe(false);
    await t.service.idle();
    expect(t.service.isApplying('hello')).toBe(false);
  });

  it('reports unknown targets and servers that are not ready', async () => {
    expect(await setup({ target: null }).service.start('x', 'dev', 'u', 'c')).toBe('not_found');
    expect(
      await setup({ target: target('private_alb', 'provisioning') }).service.start(
        'hello',
        'prod',
        'u',
        'c',
      ),
    ).toBe('server_not_ready');
  });
});
