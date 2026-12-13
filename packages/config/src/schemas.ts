import { z } from 'zod';

/** Settings every process needs. */
export const appEnv = z.object({
  IDP_ENV: z.enum(['local', 'dev', 'prod']).default('local'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
  /** Directory for <service>.log files that Alloy ships to Loki (relative paths are from the repo root). Empty = stdout only. */
  LOG_DIR: z.string().min(1).optional(),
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

/** GitHub OAuth app for platform sign-in, and the org whose members may sign in. */
export const githubOAuthEnv = z.object({
  GITHUB_OAUTH_CLIENT_ID: z.string().regex(/^[A-Za-z0-9._-]{10,64}$/),
  GITHUB_OAUTH_CLIENT_SECRET: z.string().min(20),
  GITHUB_ORG: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/),
});

/** Browser sessions. IDP_PUBLIC_URL is the address users open (the web app). */
export const sessionEnv = z.object({
  SESSION_SECRET: z.string().min(32),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24).default(8),
  /** Behind the ALB the client address comes from X-Forwarded-For; only set this when the API is reachable through a proxy only. */
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Requests per minute per client address (0 = off). Sign-in routes get a fifth of it. */
  RATE_LIMIT_PER_MIN: z.coerce.number().int().min(0).max(100000).default(300),
  IDP_PUBLIC_URL: z
    .url({ protocol: /^https?$/ })
    .default('http://127.0.0.1:5173')
    .transform((url) => url.replace(/\/+$/, '')),
});

/** Worker: how the outbox relay polls and when it gives up on an event. */
export const workerEnv = z.object({
  OUTBOX_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(10),
});

/** OpenTelemetry metrics. No endpoint = metrics off. Telegraf listens on 127.0.0.1:4317 (profile observability). */
export const telemetryEnv = z.object({
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  OTEL_METRIC_EXPORT_INTERVAL_MS: z.coerce.number().int().min(1000).max(300_000).default(10_000),
});

/**
 * GitHub App that creates and pushes app repos. All three keys or none: without them the API runs without
 * app creation. The private key stays in a file (never in .env); relative paths are from the repo root.
 */
export const githubAppEnv = z.object({
  GITHUB_APP_ID: z
    .string()
    .regex(/^\d{1,12}$/)
    .optional(),
  GITHUB_APP_INSTALLATION_ID: z
    .string()
    .regex(/^\d{1,12}$/)
    .optional(),
  GITHUB_APP_PRIVATE_KEY_FILE: z.string().min(1).optional(),
  /** Largest app ZIP accepted by the API. */
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(200).default(50),
});

/** Where generated workflows point: the platform repo (modules + node-deploy.yml) and the modules release. Both or neither. */
export const deployEnv = z.object({
  GITHUB_PLATFORM_REPO: z
    .string()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/)
    .optional(),
  MODULES_REF: z
    .string()
    .regex(/^modules-v\d+\.\d+\.\d+$/)
    .optional(),
});

/** The AWS account and region the platform manages (needed to create servers). */
export const awsEnv = z.object({
  AWS_ACCOUNT_ID: z
    .string()
    .regex(/^\d{12}$/)
    .optional(),
  AWS_REGION: z
    .string()
    .regex(/^[a-z]{2}-[a-z]+-\d$/)
    .optional(),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(10),
});

export type AppEnv = z.output<typeof appEnv>;
export type DatabaseEnv = z.output<typeof databaseEnv>;
export type ApiEnv = z.output<typeof apiEnv>;
export type GitHubOAuthEnv = z.output<typeof githubOAuthEnv>;
export type SessionEnv = z.output<typeof sessionEnv>;
export type GitHubAppEnv = z.output<typeof githubAppEnv>;
export type DeployEnv = z.output<typeof deployEnv>;
export type AwsEnv = z.output<typeof awsEnv>;
export type WorkerEnv = z.output<typeof workerEnv>;
export type TelemetryEnv = z.output<typeof telemetryEnv>;

/** Predicates for readEnvFile, so each process reads only its own keys. */
export const isAppKey = (key: string): boolean => key in appEnv.shape;
export const isDatabaseKey = (key: string): boolean => key in databaseEnv.shape;
export const isApiKey = (key: string): boolean => key in apiEnv.shape;
export const isGitHubOAuthKey = (key: string): boolean => key in githubOAuthEnv.shape;
export const isSessionKey = (key: string): boolean => key in sessionEnv.shape;
export const isWorkerKey = (key: string): boolean => key in workerEnv.shape;
export const isTelemetryKey = (key: string): boolean => key in telemetryEnv.shape;
export const isGitHubAppKey = (key: string): boolean => key in githubAppEnv.shape;
export const isDeployKey = (key: string): boolean => key in deployEnv.shape;
export const isAwsKey = (key: string): boolean => key in awsEnv.shape;
