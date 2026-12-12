// Emit one `system.ping` event: node src/emit-ping.ts ["message"]
// Proves the whole path on a running worker: outbox → queue → handler → audit.events.
import { databaseEnv, isDatabaseKey, loadConfig, readEnvFile } from '@idp/config';
import { createPrismaClient, databaseUrl, insertOutbox } from '@idp/db';
import { newEvent } from '@idp/events';
import { randomUUID } from 'node:crypto';

// Only database keys; exported shell variables win over .env (CI has no .env).
const fromShell = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => isDatabaseKey(key)),
);
const env = loadConfig(
  { db: databaseEnv },
  { ...readEnvFile(new URL('../../../.env', import.meta.url), isDatabaseKey), ...fromShell },
);
const prisma = createPrismaClient(databaseUrl(env.db));
try {
  const message = process.argv[2] ?? 'ping';
  const eventId = await insertOutbox(
    prisma,
    newEvent('system.ping', {
      aggregateType: 'system',
      aggregateId: randomUUID(),
      payload: { message },
      correlationId: `ping-${randomUUID()}`,
    }),
  );
  process.stdout.write(`queued ${eventId}\n`);
} finally {
  await prisma.$disconnect();
}
