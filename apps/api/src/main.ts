// Entry point: node src/main.ts (Node strips the types; no build step).
import {
  apiEnv,
  appEnv,
  ConfigError,
  databaseEnv,
  isApiKey,
  isAppKey,
  isDatabaseKey,
  loadConfig,
  readEnvFile,
} from '@idp/config';
import { createPrismaClient, databaseUrl } from '@idp/db';
import { createLogger } from '@idp/logger';
import packageJson from '../package.json' with { type: 'json' };
import { buildApp } from './app.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
const needed = (key: string): boolean => isAppKey(key) || isApiKey(key) || isDatabaseKey(key);

function readConfig() {
  // Only the keys this process needs; exported shell variables win over .env.
  const fromShell = Object.fromEntries(Object.entries(process.env).filter(([key]) => needed(key)));
  return loadConfig(
    { app: appEnv, api: apiEnv, db: databaseEnv },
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
