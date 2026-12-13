import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InfrastructureError } from '@idp/domain';
import type {
  InfrastructureRunner,
  Stack,
  StackOutputs,
  StackRequest,
} from '@idp/domain';
import type { Logger } from '@idp/logger';
import { INSTANCE_NAME, STACK_INPUTS } from './stacks.ts';

export interface ExecResult {
  readonly code: number;
  readonly output: string;
  readonly timedOut: boolean;
}
/** Runs a program with fixed arguments (never through a shell). Injected in tests. */
export type Exec = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: Record<string, string>; timeoutMs: number },
) => Promise<ExecResult>;

const MAX_OUTPUT = 200_000;

export const nodeExec: Exec = (file, args, { cwd, env, timeoutMs }) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { cwd, env, timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, killSignal: 'SIGTERM' },
      (error, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`.slice(-MAX_OUTPUT);
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({ code, output, timedOut: error?.killed === true });
      },
    );
  });

export interface TerraformRunnerOptions {
  /** The repository root (where scripts/tf.sh and terraform/ live). */
  readonly repoRoot: string;
  readonly logger?: Logger;
  readonly exec?: Exec;
  /** Per terraform run. Default 20 minutes (an EC2 instance plus bootstrap takes a few). */
  readonly timeoutMs?: number;
}

/** The last meaningful lines of Terraform's output (its "Error:" blocks), for a short, safe message. */
function errorTail(output: string): string {
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean);
  const errors = lines.filter((l) => /error/i.test(l)).slice(-3);
  return (errors.length > 0 ? errors : lines.slice(-3)).join(' | ').slice(0, 400);
}

/**
 * Runs the per-server stacks with `scripts/tf.sh` (which reads `.env`, uses the
 * S3 state and handles locking). Inputs are validated against the stack's schema
 * and written to the instance's tfvars file; names are checked before they reach a command line.
 */
export function createTerraformRunner(options: TerraformRunnerOptions): InfrastructureRunner {
  const exec = options.exec ?? nodeExec;
  const timeoutMs = options.timeoutMs ?? 20 * 60_000;
  const script = join(options.repoRoot, 'scripts/tf.sh');
  const childEnv: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
    LANG: 'C',
    TERM: 'dumb',
  };
  const instancesDir = (stack: Stack) =>
    join(options.repoRoot, 'terraform/per-server', stack, 'instances');

  function check(stack: Stack, instance: string): void {
    if (!Object.hasOwn(STACK_INPUTS, stack)) {
      throw new InfrastructureError('invalid_input', 'unknown stack');
    }
    if (!INSTANCE_NAME.test(instance)) {
      throw new InfrastructureError('invalid_input', 'invalid instance name');
    }
  }
  async function tf(command: string, stack: Stack, instance: string, extra: string[]) {
    const result = await exec(
      'bash',
      [script, command, '-s', stack, '-i', instance, '--', ...extra],
      { cwd: options.repoRoot, env: childEnv, timeoutMs },
    );
    if (result.timedOut) {
      throw new InfrastructureError('timeout', `terraform ${command} ${stack}/${instance} timed out`);
    }
    if (result.code !== 0) {
      throw new InfrastructureError(
        'failed',
        `terraform ${command} ${stack}/${instance} failed (exit ${String(result.code)}): ${errorTail(result.output)}`,
      );
    }
    return result.output;
  }

  return {
    async apply(request: StackRequest): Promise<StackOutputs> {
      check(request.stack, request.instance);
      const parsed = STACK_INPUTS[request.stack].safeParse(request.vars);
      if (!parsed.success) {
        const keys = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(root)'))];
        throw new InfrastructureError('invalid_input', `invalid inputs: ${keys.join(', ')}`);
      }
      mkdirSync(instancesDir(request.stack), { recursive: true });
      writeFileSync(
        join(instancesDir(request.stack), `${request.instance}.tfvars.json`),
        `${JSON.stringify(parsed.data, null, 2)}\n`,
      );
      options.logger?.info({ stack: request.stack, instance: request.instance }, 'terraform apply');
      await tf('apply', request.stack, request.instance, ['-auto-approve', '-input=false', '-no-color']);
      const out = await tf('output', request.stack, request.instance, ['-json']);
      return parseOutputs(out);
    },

    async destroy({ stack, instance, vars }) {
      check(stack, instance);
      if (vars !== undefined) {
        const parsed = STACK_INPUTS[stack].safeParse(vars);
        if (!parsed.success) {
          const keys = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(root)'))];
          throw new InfrastructureError('invalid_input', `invalid inputs: ${keys.join(', ')}`);
        }
        mkdirSync(instancesDir(stack), { recursive: true });
        writeFileSync(
          join(instancesDir(stack), `${instance}.tfvars.json`),
          `${JSON.stringify(parsed.data, null, 2)}\n`,
        );
      }
      options.logger?.info({ stack, instance }, 'terraform destroy');
      await tf('destroy', stack, instance, ['-auto-approve', '-input=false', '-no-color']);
      rmSync(join(instancesDir(stack), `${instance}.tfvars.json`), { force: true });
    },
  };
}

/** `terraform output -json`: `{ name: { value, sensitive } }`, after tf.sh's own header line. */
export function parseOutputs(text: string): StackOutputs {
  const start = text.indexOf('\n{');
  const json = start >= 0 ? text.slice(start + 1) : text;
  const end = json.lastIndexOf('}');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json.slice(0, end + 1));
  } catch {
    throw new InfrastructureError('failed', 'could not read terraform outputs');
  }
  const result: Record<string, string> = {};
  if (typeof parsed === 'object' && parsed !== null) {
    for (const [key, entry] of Object.entries(parsed)) {
      const e = entry as { value?: unknown; sensitive?: unknown };
      if (e.sensitive === true) continue;
      if (typeof e.value === 'string' || typeof e.value === 'number') result[key] = String(e.value);
    }
  }
  return result;
}
