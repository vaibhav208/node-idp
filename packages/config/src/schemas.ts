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

/** HTTP API listener. Binds to 127.0.0.1 unless told otherwise. */
export const apiEnv = z.object({
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
});

export type AppEnv = z.output<typeof appEnv>;
export type DatabaseEnv = z.output<typeof databaseEnv>;
export type ApiEnv = z.output<typeof apiEnv>;

/** Predicates for readEnvFile, so each process reads only its own keys. */
export const isAppKey = (key: string): boolean => key in appEnv.shape;
export const isDatabaseKey = (key: string): boolean => key in databaseEnv.shape;
export const isApiKey = (key: string): boolean => key in apiEnv.shape;
