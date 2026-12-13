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
) => Promise<string>;

export function createScriptRunner(repoRoot: string): ScriptRunner {
  return (script, args, timeoutMs) =>
    new Promise<string>((resolve, reject) => {
      execFile(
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
