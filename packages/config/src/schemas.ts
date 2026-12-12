import { z } from 'zod';

/** Settings every process needs. */
export const appEnv = z.object({
  IDP_ENV: z.enum(['local', 'dev', 'prod']).default('local'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
  IDP_NAME_PREFIX: z
    .string()
    .regex(/^[a-z0-9-]{3,12}$/)
    .default('idp'),
});

/** PostgreSQL connection settings (local Compose Postgres by default). */
export const databaseEnv = z.object({
  POSTGRES_HOST: z.string().default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string(),
  POSTGRES_USER: z.string(),
  POSTGRES_PASSWORD: z.string(),
});

export type AppEnv = z.output<typeof appEnv>;
export type DatabaseEnv = z.output<typeof databaseEnv>;

/** Predicates for readEnvFile, so each process reads only its own keys. */
export const isAppKey = (key: string): boolean => key in appEnv.shape;
export const isDatabaseKey = (key: string): boolean => key in databaseEnv.shape;
