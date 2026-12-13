import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InfrastructureError } from '@idp/domain';
import { describe, expect, it } from 'vitest';
import { createTerraformRunner, parseOutputs } from './runner.ts';
import type { Exec } from './runner.ts';

const root = () => mkdtempSync(join(tmpdir(), 'tfroot-'));
const HOST = { placement: 'private_alb', instance_type: 't3.micro', az_index: 0, node_major: 24, root_volume_gb: 16 };
const OUT = '==> output ec2-node-host/web-1\n{\n  "instance_id": {"value": "i-0abc", "type": "string", "sensitive": false},\n  "secret": {"value": "s3cr3t", "sensitive": true},\n  "az": {"value": "ap-south-1a"}\n}\n';

function fake(results: Partial<{ code: number; output: string; timedOut: boolean }>[] = []) {
  const calls: { args: readonly string[]; env: Record<string, string> }[] = [];
  const exec: Exec = (_file, args, o) => {
    calls.push({ args, env: o.env });
    const r = results[calls.length - 1] ?? {};
    return Promise.resolve({ code: r.code ?? 0, output: r.output ?? (args[1] === 'output' ? OUT : 'ok'), timedOut: r.timedOut ?? false });
  };
  return { exec, calls };
}
const reasonOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof InfrastructureError) return e;
    throw e;
  }
  return undefined;
};

describe('createTerraformRunner', () => {
  it('writes the validated inputs, applies without a shell, and returns non-sensitive outputs', async () => {
    const dir = root();
    const { exec, calls } = fake();
    const out = await createTerraformRunner({ repoRoot: dir, exec }).apply({ stack: 'ec2-node-host', instance: 'web-1', vars: HOST });

    expect(out).toEqual({ instance_id: 'i-0abc', az: 'ap-south-1a' });
    expect(calls.map((c) => c.args.slice(1, 6).join(' '))).toEqual([
      'apply -s ec2-node-host -i web-1',
      'output -s ec2-node-host -i web-1',
    ]);
    expect(calls[0]?.args).toContain('-auto-approve');
    const file = join(dir, 'terraform/per-server/ec2-node-host/instances/web-1.tfvars.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(HOST);
  });

  it('passes only PATH, HOME and display settings to the child, never AWS or app secrets', async () => {
    process.env.AWS_SECRET_ACCESS_KEY = 'should-not-leak';
    const { exec, calls } = fake();
    await createTerraformRunner({ repoRoot: root(), exec }).apply({ stack: 'ec2-node-host', instance: 'web-1', vars: HOST });
    expect(Object.keys(calls[0]?.env ?? {}).sort()).toEqual(['HOME', 'LANG', 'PATH', 'TERM']);
    delete process.env.AWS_SECRET_ACCESS_KEY;
  });

  it.each([
    ['unknown input key', { ...HOST, extra: 1 }],
    ['bad instance type', { ...HOST, instance_type: 't3 micro; rm -rf /' }],
    ['bad node version', { ...HOST, node_major: 18 }],
  ])('refuses %s before running anything', async (_label, vars) => {
    const { exec, calls } = fake();
    const error = await reasonOf(createTerraformRunner({ repoRoot: root(), exec }).apply({ stack: 'ec2-node-host', instance: 'web-1', vars }));
    expect(error?.reason).toBe('invalid_input');
    expect(error?.message).not.toContain('rm -rf');
    expect(calls).toHaveLength(0);
  });

  it.each(['../web', 'Web 1', 'a;b', 'x'])('refuses instance name %j', async (instance) => {
    const { exec, calls } = fake();
    const error = await reasonOf(createTerraformRunner({ repoRoot: root(), exec }).destroy({ stack: 'ec2-node-host', instance }));
    expect(error?.reason).toBe('invalid_input');
    expect(calls).toHaveLength(0);
  });

  it('refuses an unknown stack, including inherited property names', async () => {
    const { exec } = fake();
    const runner = createTerraformRunner({ repoRoot: root(), exec });
    // @ts-expect-error not a real stack
    expect((await reasonOf(runner.destroy({ stack: 'constructor', instance: 'web-1' })))?.reason).toBe('invalid_input');
  });

  it('reports a failed run with Terraform error lines, and a timeout', async () => {
    const failed = await reasonOf(
      createTerraformRunner({ repoRoot: root(), exec: fake([{ code: 1, output: 'blah\nError: creating EC2 Instance: InsufficientInstanceCapacity\nmore' }]).exec }).apply({ stack: 'ec2-node-host', instance: 'web-1', vars: HOST }),
    );
    expect(failed).toMatchObject({ reason: 'failed' });
    expect(failed?.message).toContain('InsufficientInstanceCapacity');

    const slow = await reasonOf(
      createTerraformRunner({ repoRoot: root(), exec: fake([{ code: 1, timedOut: true }]).exec }).apply({ stack: 'ec2-node-host', instance: 'web-1', vars: HOST }),
    );
    expect(slow?.reason).toBe('timeout');
  });

  it('destroys and removes the instance inputs file', async () => {
    const dir = root();
    const { exec, calls } = fake();
    const runner = createTerraformRunner({ repoRoot: dir, exec });
    await runner.apply({ stack: 'ec2-node-host', instance: 'web-1', vars: HOST });
    const file = join(dir, 'terraform/per-server/ec2-node-host/instances/web-1.tfvars.json');
    expect(existsSync(file)).toBe(true);
    await runner.destroy({ stack: 'ec2-node-host', instance: 'web-1' });
    expect(existsSync(file)).toBe(false);
    expect(calls.at(-1)?.args[1]).toBe('destroy');
  });

  it('writes the inputs again for a destroy when given, so it works after they were removed', async () => {
    const dir = root();
    const { exec, calls } = fake();
    const runner = createTerraformRunner({ repoRoot: dir, exec });
    const file = join(dir, 'terraform/per-server/app-route/instances/hello.tfvars.json');
    let seenAtRun = false;
    const spy = createTerraformRunner({
      repoRoot: dir,
      exec: (...args) => {
        seenAtRun = existsSync(file);
        return exec(...args);
      },
    });
    await spy.destroy({ stack: 'app-route', instance: 'hello', vars: { server: 'web-1', priority: 103 } });
    expect(seenAtRun).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(calls.at(-1)?.args[1]).toBe('destroy');
    const bad = await reasonOf(runner.destroy({ stack: 'app-route', instance: 'hello', vars: { server: 'Bad Name!', priority: 1 } }));
    expect(bad?.reason).toBe('invalid_input');
  });

  it('validates the other stacks too', async () => {
    const { exec } = fake();
    const runner = createTerraformRunner({ repoRoot: root(), exec });
    await runner.apply({ stack: 'app-route', instance: 'hello', vars: { server: 'web-1', priority: 100 } });
    const bad = await reasonOf(runner.apply({ stack: 'app-deploy-access', instance: 'hello-dev', vars: { app: 'hello', environment: 'dev', server: 'web-1', github_repo: 'hello', github_repo_id: 0, github_org_id: 1 } }));
    expect(bad?.reason).toBe('invalid_input');
  });
});

describe('parseOutputs', () => {
  it('skips the header and sensitive values, and rejects garbage', () => {
    expect(parseOutputs(OUT)).toEqual({ instance_id: 'i-0abc', az: 'ap-south-1a' });
    expect(() => parseOutputs('not json')).toThrow(InfrastructureError);
  });
});
