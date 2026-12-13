import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackupWriter, RemoteDocument } from './service.ts';

/** Runs `bash <script> <args>` with a minimal environment; resolves with stdout. */
export type ScriptRunner = (
  script: string,
  args: readonly string[],
  timeoutMs: number,
  /** Written to the script's stdin (secret values travel this way, never as arguments). */
  input?: string,
) => Promise<string>;

export function createScriptRunner(repoRoot: string): ScriptRunner {
  return (script, args, timeoutMs, input) =>
    new Promise<string>((resolve, reject) => {
      const child = execFile(
        'bash',
        [join(repoRoot, script), ...args],
        {
          cwd: repoRoot,
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          // Only what the script needs; it reads the AWS keys from .env itself.
          env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LANG: 'C' },
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve(stdout);
            return;
          }
          const tail = `${stdout}\n${stderr}`.trim().split('\n').slice(-3).join(' | ');
          reject(new Error(`${script} failed: ${tail.slice(0, 300)}`));
        },
      );
      // Always close stdin so a script that reads it never waits forever.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input ?? '');
    });
}

const SERVER = /^[a-z0-9-]{3,40}$/;
const APP = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
const DOCUMENTS: Readonly<Record<string, RegExp>> = {
  // document name => pattern its only parameter (AppName) must match
  RemoveApp: /^[a-z][a-z0-9-]{1,18}[a-z0-9]$/,
};

/** Runs a fixed set of IDP documents on a server through scripts/ssm-run.sh (operator role, tag-scoped). */
export function createRemoteDocument(run: ScriptRunner): RemoteDocument {
  return async (server, document, parameters) => {
    const pattern = Object.hasOwn(DOCUMENTS, document) ? DOCUMENTS[document] : undefined;
    if (!pattern) throw new Error('document not allowed');
    if (!SERVER.test(server)) throw new Error('invalid server name');
    const keys = Object.keys(parameters);
    const appName = parameters.AppName;
    if (keys.length !== 1 || appName === undefined || !pattern.test(appName)) {
      throw new Error('invalid document parameters');
    }
    await run(
      'scripts/ssm-run.sh',
      ['-s', server, '-d', document, '-p', `AppName=${appName}`, '-w', '300'],
      6 * 60_000,
    );
  };
}

/** Writes the files to a private temp folder, uploads it with scripts/backup-put.sh, and cleans up. */
export function createBackupWriter(run: ScriptRunner): BackupWriter {
  return async (app, files) => {
    if (!APP.test(app)) throw new Error('invalid app name');
    const dir = await mkdtemp(join(tmpdir(), 'idp-backup-'));
    try {
      for (const [name, bytes] of files) {
        if (!/^[A-Za-z0-9._-]{1,60}$/.test(name)) throw new Error('invalid backup file name');
        await writeFile(join(dir, name), bytes, { mode: 0o600 });
      }
      const out = await run('scripts/backup-put.sh', ['-a', app, '-d', dir], 10 * 60_000);
      const location = out.trim().split('\n').at(-1) ?? '';
      if (!/^s3:\/\/[a-z0-9.-]+\/[a-z0-9-]+\/\d{8}T\d{6}Z\/$/.test(location)) {
        throw new Error('the backup upload did not report where it went');
      }
      return { location };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

export interface RuntimeSetting {
  readonly name: string;
  readonly secret: boolean;
  /** null for secrets: Parameter Store values are never read back to the platform. */
  readonly value: string | null;
}

/** An app's runtime settings in Parameter Store, through scripts/runtime-env.sh. */
export interface RuntimeEnv {
  list(app: string, env: string): Promise<RuntimeSetting[]>;
  put(
    app: string,
    env: string,
    variables: Readonly<Record<string, string>>,
    secrets: Readonly<Record<string, string>>,
  ): Promise<void>;
  remove(app: string, env: string, name: string): Promise<void>;
  removeApp(app: string): Promise<void>;
}

const ENV_NAME = /^[a-z][a-z0-9-]{1,18}[a-z0-9]$/;
const SETTING = /^[A-Z][A-Z0-9_]{0,63}$/;

export function createRuntimeEnv(run: ScriptRunner): RuntimeEnv {
  const script = 'scripts/runtime-env.sh';
  const check = (app: string, env?: string) => {
    if (!APP.test(app)) throw new Error('invalid app name');
    if (env !== undefined && !ENV_NAME.test(env)) throw new Error('invalid environment name');
  };
  return {
    async list(app, env) {
      check(app, env);
      const out = await run(script, ['list', '-a', app, '-e', env], 60_000);
      const parsed: unknown = JSON.parse(out.trim().split('\n').at(-1) ?? '[]');
      if (!Array.isArray(parsed)) throw new Error('unexpected answer from runtime-env.sh');
      return parsed.map((p: { name: string; secret: boolean; value: string | null }) => ({
        name: p.name,
        secret: p.secret,
        value: p.secret ? null : p.value,
      }));
    },
    async put(app, env, variables, secrets) {
      check(app, env);
      const body: Record<string, { value: string; secret: boolean }> = {};
      for (const [name, value] of Object.entries(variables)) body[name] = { value, secret: false };
      for (const [name, value] of Object.entries(secrets)) body[name] = { value, secret: true };
      for (const name of Object.keys(body)) {
        if (!SETTING.test(name)) throw new Error('invalid setting name');
      }
      if (Object.keys(body).length === 0) return;
      await run(script, ['put', '-a', app, '-e', env], 120_000, JSON.stringify(body));
    },
    async remove(app, env, name) {
      check(app, env);
      if (!SETTING.test(name)) throw new Error('invalid setting name');
      await run(script, ['delete', '-a', app, '-e', env, '-n', name], 60_000);
    },
    async removeApp(app) {
      check(app);
      await run(script, ['delete-app', '-a', app], 120_000);
    },
  };
}

/** Rolls an app back on one server with the IDP-Rollback document (fixed arguments, validated). */
export function createRollbackRunner(
  run: ScriptRunner,
): (server: string, app: string, toSha: string) => Promise<void> {
  return async (server, app, toSha) => {
    if (!SERVER.test(server)) throw new Error('invalid server name');
    if (!APP.test(app)) throw new Error('invalid app name');
    if (!/^([0-9a-f]{7,64}|previous)$/.test(toSha)) throw new Error('invalid release');
    await run(
      'scripts/ssm-run.sh',
      ['-s', server, '-d', 'Rollback', '-p', `AppName=${app}`, '-p', `ToSha=${toSha}`, '-w', '300'],
      6 * 60_000,
    );
  };
}

/** One GET with a short timeout and no redirects followed; the HTTP status, or null. */
export async function probeUrl(url: string): Promise<number | null> {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return null;
  }
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

/** Reads the tail of an app's PM2 logs with the IDP-AppLogs document (raw output, capped). */
export function createLogReader(
  run: ScriptRunner,
): (server: string, app: string, lines: number) => Promise<string> {
  return async (server, app, lines) => {
    if (!SERVER.test(server)) throw new Error('invalid server name');
    if (!APP.test(app)) throw new Error('invalid app name');
    if (!Number.isInteger(lines) || lines < 10 || lines > 500)
      throw new Error('invalid line count');
    const out = await run(
      'scripts/ssm-run.sh',
      [
        '-r',
        '-s',
        server,
        '-d',
        'AppLogs',
        '-p',
        `AppName=${app}`,
        '-p',
        `Lines=${String(lines)}`,
        '-w',
        '90',
      ],
      3 * 60_000,
    );
    return out.replace(ANSI, '').slice(-200_000);
  };
}
