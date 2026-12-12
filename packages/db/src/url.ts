import { databaseEnv, isDatabaseKey, loadConfig, readEnvFile } from '@idp/config';
import type { DatabaseEnv } from '@idp/config';

/** The repo's .env (packages/db/src → repo root). */
export const DEFAULT_ENV_FILE = new URL('../../../.env', import.meta.url);

/**
 * Database settings from .env (only POSTGRES_* keys are read) with exported
 * shell variables taking precedence. Throws ConfigError if something is missing.
 */
export function loadDatabaseEnv(envFile: string | URL = DEFAULT_ENV_FILE): DatabaseEnv {
  const fromShell = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => isDatabaseKey(key)),
  );
  return loadConfig({ db: databaseEnv }, { ...readEnvFile(envFile, isDatabaseKey), ...fromShell })
    .db;
}

/** postgresql:// URL with user, password and database name URL-encoded. */
export function databaseUrl(db: DatabaseEnv, database: string = db.POSTGRES_DB): string {
  const user = encodeURIComponent(db.POSTGRES_USER);
  const password = encodeURIComponent(db.POSTGRES_PASSWORD);
  const host = db.POSTGRES_HOST.includes(':') ? `[${db.POSTGRES_HOST}]` : db.POSTGRES_HOST;
  return `postgresql://${user}:${password}@${host}:${String(db.POSTGRES_PORT)}/${encodeURIComponent(database)}`;
}
