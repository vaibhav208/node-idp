// Entry point: node src/main.ts (Node strips the types; no build step).
import {
  appEnv,
  ConfigError,
  databaseEnv,
  isAppKey,
  isDatabaseKey,
  isWorkerKey,
  loadConfig,
  readEnvFile,
  workerEnv,
} from '@idp/config';
import { createPrismaClient, databaseUrl } from '@idp/db';
import { createLogger } from '@idp/logger';
import { createQueueClient } from '@idp/queue';
import { createEventHandler } from './handler.ts';
import { runLoop } from './loop.ts';
import { countParked, relayOnce } from './relay.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
const needed = (key: string): boolean => isAppKey(key) || isDatabaseKey(key) || isWorkerKey(key);
const PARKED_CHECK_MS = 60_000;

function readConfig() {
  // Only the keys this process needs; exported shell variables win over .env.
  const fromShell = Object.fromEntries(Object.entries(process.env).filter(([key]) => needed(key)));
  return loadConfig(
    { app: appEnv, db: databaseEnv, worker: workerEnv },
    { ...readEnvFile(ENV_FILE, needed), ...fromShell },
  );
}

async function main(): Promise<void> {
  let config;
  try {
    config = readConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    createLogger({ name: 'worker' }).fatal({ problems: error.problems }, 'invalid configuration');
    process.exit(1);
  }

  const logger = createLogger({ name: 'worker', level: config.app.LOG_LEVEL });
  const url = databaseUrl(config.db);
  const prisma = createPrismaClient(url);
  const queue = createQueueClient({ connectionString: url, logger });
  const { OUTBOX_POLL_MS, OUTBOX_BATCH_SIZE, OUTBOX_MAX_ATTEMPTS } = config.worker;

  await queue.start();
  await queue.consume(createEventHandler(prisma, logger));

  const stop = new AbortController();
  let lastParkedCheck = 0;
  const relay = runLoop({
    pollMs: OUTBOX_POLL_MS,
    batchSize: OUTBOX_BATCH_SIZE,
    logger,
    signal: stop.signal,
    round: async () => {
      const result = await relayOnce(prisma, (id, envelope) => queue.publish(id, envelope), {
        batchSize: OUTBOX_BATCH_SIZE,
        maxAttempts: OUTBOX_MAX_ATTEMPTS,
      });
      if (result.published + result.failed + result.rejected > 0) {
        logger.info(result, 'relay round');
      }
      // Once a minute, say loudly if events are parked or dead-lettered: someone must look.
      if (Date.now() - lastParkedCheck >= PARKED_CHECK_MS) {
        lastParkedCheck = Date.now();
        const [parked, dead] = await Promise.all([
          countParked(prisma, OUTBOX_MAX_ATTEMPTS),
          queue.deadLetterCount(),
        ]);
        if (parked > 0 || dead > 0) {
          logger.warn({ parkedInOutbox: parked, deadLettered: dead }, 'events need attention');
        }
      }
      return result.published + result.failed + result.rejected;
    },
  });

  logger.info(
    { pollMs: OUTBOX_POLL_MS, batchSize: OUTBOX_BATCH_SIZE, maxAttempts: OUTBOX_MAX_ATTEMPTS },
    'worker started',
  );

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    stop.abort();
    relay
      .then(() => queue.stop())
      .then(() => prisma.$disconnect())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          logger.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      shutdown(signal);
    });
  }
}

await main();
