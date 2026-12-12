// Entry point: node src/main.ts (Node strips the types; no build step).
import { fileURLToPath } from 'node:url';
import {
  apiEnv,
  appEnv,
  ConfigError,
  databaseEnv,
  githubOAuthEnv,
  isApiKey,
  isAppKey,
  isDatabaseKey,
  isGitHubOAuthKey,
  isSessionKey,
  isTelemetryKey,
  loadConfig,
  readEnvFile,
  sessionEnv,
  telemetryEnv,
} from '@idp/config';
import { createPrismaClient, databaseUrl } from '@idp/db';
import { createLogger, logFilePath } from '@idp/logger';
import { createGitHubOAuth } from '@idp/provider-github';
import { startTelemetry } from '@idp/telemetry';
import packageJson from '../package.json' with { type: 'json' };
import { buildApp } from './app.ts';
import { createPrismaAuthStore } from './auth/prisma-store.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** `{ file }` when LOG_DIR is set, so the log file is written next to stdout. */
const fileOption = (dir: string | undefined) => {
  const file = logFilePath(dir, 'api', REPO_ROOT);
  return file === undefined ? {} : { file };
};
const needed = (key: string): boolean =>
  isAppKey(key) ||
  isApiKey(key) ||
  isDatabaseKey(key) ||
  isGitHubOAuthKey(key) ||
  isSessionKey(key) ||
  isTelemetryKey(key);

function readConfig() {
  // Only the keys this process needs; exported shell variables win over .env.
  const fromShell = Object.fromEntries(Object.entries(process.env).filter(([key]) => needed(key)));
  return loadConfig(
    {
      app: appEnv,
      api: apiEnv,
      db: databaseEnv,
      oauth: githubOAuthEnv,
      session: sessionEnv,
      telemetry: telemetryEnv,
    },
    { ...readEnvFile(ENV_FILE, needed), ...fromShell },
  );
}

async function main(): Promise<void> {
  let config;
  try {
    config = readConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    createLogger({ name: 'api' }).fatal({ problems: error.problems }, 'invalid configuration');
    process.exit(1);
  }

  const logger = createLogger({
    name: 'api',
    level: config.app.LOG_LEVEL,
    ...fileOption(config.app.LOG_DIR),
  });
  const telemetry = startTelemetry({
    serviceName: 'api',
    environment: config.app.IDP_ENV,
    endpoint: config.telemetry.OTEL_EXPORTER_OTLP_ENDPOINT,
    exportIntervalMs: config.telemetry.OTEL_METRIC_EXPORT_INTERVAL_MS,
  });
  const prisma = createPrismaClient(databaseUrl(config.db));
  const app = buildApp({
    logger,
    version: packageJson.version,
    meter: telemetry.meter,
    checkDatabase: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    auth: {
      provider: createGitHubOAuth({
        clientId: config.oauth.GITHUB_OAUTH_CLIENT_ID,
        clientSecret: config.oauth.GITHUB_OAUTH_CLIENT_SECRET,
      }),
      store: createPrismaAuthStore(prisma),
      sessionSecret: config.session.SESSION_SECRET,
      sessionTtlHours: config.session.SESSION_TTL_HOURS,
      publicUrl: config.session.IDP_PUBLIC_URL,
      // The web app forwards /api/* to this API (Vite proxy now, Nginx in Phase 9).
      callbackUrl: `${config.session.IDP_PUBLIC_URL}/api/auth/github/callback`,
      org: config.oauth.GITHUB_ORG,
    },
  });
  app.addHook('onClose', async () => {
    await prisma.$disconnect();
    await telemetry.shutdown();
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      app.log.info({ signal }, 'shutting down');
      app.close().then(
        () => process.exit(0),
        (error: unknown) => {
          app.log.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
    });
  }

  await app.listen({ host: config.api.API_HOST, port: config.api.API_PORT });
}

await main();
