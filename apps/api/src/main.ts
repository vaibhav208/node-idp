// Entry point: node src/main.ts (Node strips the types; no build step).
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
  loadConfig,
  readEnvFile,
  sessionEnv,
} from '@idp/config';
import { createPrismaClient, databaseUrl } from '@idp/db';
import { createLogger } from '@idp/logger';
import { createGitHubOAuth } from '@idp/provider-github';
import packageJson from '../package.json' with { type: 'json' };
import { buildApp } from './app.ts';
import { createPrismaAuthStore } from './auth/prisma-store.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
const needed = (key: string): boolean =>
  isAppKey(key) ||
  isApiKey(key) ||
  isDatabaseKey(key) ||
  isGitHubOAuthKey(key) ||
  isSessionKey(key);

function readConfig() {
  // Only the keys this process needs; exported shell variables win over .env.
  const fromShell = Object.fromEntries(Object.entries(process.env).filter(([key]) => needed(key)));
  return loadConfig(
    { app: appEnv, api: apiEnv, db: databaseEnv, oauth: githubOAuthEnv, session: sessionEnv },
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

  const logger = createLogger({ name: 'api', level: config.app.LOG_LEVEL });
  const prisma = createPrismaClient(databaseUrl(config.db));
  const app = buildApp({
    logger,
    version: packageJson.version,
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
