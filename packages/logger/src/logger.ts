import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { pino } from 'pino';
import type { DestinationStream, LevelWithSilent, Logger } from 'pino';
import { getLogContext } from './context.ts';

export type { Logger } from 'pino';

/** Field names whose values are always replaced with "[redacted]", at the top level and one level down. */
const SECRET_FIELDS = [
  'password',
  'secret',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'sessionToken',
  'authorization',
  'cookie',
  'secretAccessKey',
  'privateKey',
  'clientSecret',
  'databaseUrl',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'POSTGRES_PASSWORD',
  'SESSION_SECRET',
  'GITHUB_OAUTH_CLIENT_SECRET',
] as const;

export const REDACT_PATHS: readonly string[] = [
  ...SECRET_FIELDS,
  ...SECRET_FIELDS.map((field) => `*.${field}`),
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

export interface LoggerOptions {
  /** Service name, e.g. "api" or "worker"; becomes the `service` field. */
  readonly name: string;
  readonly level?: LevelWithSilent;
  /** Extra pino redact paths on top of REDACT_PATHS. */
  readonly redact?: readonly string[];
  /** Where to write; defaults to stdout. */
  readonly destination?: DestinationStream;
  /**
   * Also append every line to this file (the directory is created). Alloy tails
   * it into Loki. Ignored when `destination` is given.
   */
  readonly file?: string;
}

function defaultDestination(file: string | undefined): DestinationStream {
  const stdout = pino.destination(1);
  if (file === undefined) return stdout;
  mkdirSync(dirname(file), { recursive: true });
  // Asynchronous file writes: a slow disk never blocks a request.
  return pino.multistream([
    { stream: stdout },
    { stream: pino.destination({ dest: file, sync: false }) },
  ]);
}

/** JSON logger: ISO time, string levels, redaction, and the current withLogContext fields. */
export function createLogger(options: LoggerOptions): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      base: { service: options.name },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      redact: { paths: [...REDACT_PATHS, ...(options.redact ?? [])], censor: '[redacted]' },
      // Context fields, minus any a child logger already binds (Fastify's
      // per-request logger binds requestId), so no key appears twice.
      mixin: (_merge, _level, logger) => {
        const context = getLogContext();
        const bound = logger.bindings();
        return Object.fromEntries(Object.entries(context).filter(([key]) => !(key in bound)));
      },
    },
    options.destination ?? defaultDestination(options.file),
  );
}

/**
 * Where a service writes its log file: `<dir>/<service>.log`, with a relative
 * `dir` taken from `baseDir` (the repo root). Undefined when `dir` is unset or empty.
 */
export function logFilePath(
  dir: string | undefined,
  service: string,
  baseDir: string,
): string | undefined {
  if (dir === undefined || dir.trim() === '') return undefined;
  return resolve(baseDir, dir.trim(), `${service}.log`);
}
