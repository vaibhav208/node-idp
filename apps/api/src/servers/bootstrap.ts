import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { Logger } from '@idp/logger';

export interface BootstrapOptions {
  readonly repoRoot: string;
  readonly logger: Logger;
  readonly nodeMajor?: 22 | 24;
  /** A new instance needs a minute or two before the SSM agent registers. */
  readonly attempts?: number;
  readonly pauseMs?: number;
  /** Test seam: replaces running `scripts/ssm-run.sh`. */
  readonly run?: (args: readonly string[]) => Promise<void>;
}

const SERVER_NAME = /^[a-z0-9-]{3,40}$/;

/** Installs Node, PM2 and Nginx on a new server by running the IDP-BootstrapHost document. */
export function createBootstrapper(options: BootstrapOptions): (server: string) => Promise<void> {
  const attempts = options.attempts ?? 8;
  const pauseMs = options.pauseMs ?? 30_000;
  const run =
    options.run ??
    ((args: readonly string[]) =>
      new Promise<void>((resolve, reject) => {
        execFile(
          'bash',
          [join(options.repoRoot, 'scripts/ssm-run.sh'), ...args],
          // Only what the script needs; it reads the AWS keys from .env itself.
          {
            cwd: options.repoRoot,
            timeout: 15 * 60_000,
            env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LANG: 'C' },
          },
          (error, stdout, stderr) => {
            if (!error) {
              resolve();
              return;
            }
            const tail = `${stdout}\n${stderr}`.trim().split('\n').slice(-3).join(' | ');
            reject(new Error(`bootstrap failed: ${tail.slice(0, 300)}`));
          },
        );
      }));

  return async (server) => {
    // The name goes to a script as an argument: refuse anything unexpected.
    if (!SERVER_NAME.test(server)) throw new Error('invalid server name');
    let last: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await run([
          '-s',
          server,
          '-d',
          'BootstrapHost',
          '-p',
          `NodeMajor=${options.nodeMajor ?? 24}`,
          '-w',
          '720',
        ]);
        return;
      } catch (error) {
        last = error;
        options.logger.warn({ server, attempt, attempts }, 'bootstrap not done yet');
        if (attempt < attempts) await new Promise((r) => setTimeout(r, pauseMs));
      }
    }
    throw last instanceof Error ? last : new Error('bootstrap failed');
  };
}
