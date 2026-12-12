// The whole path on real Postgres and real pg-boss: outbox → relay → queue → handler → audit.events.
import { randomUUID } from 'node:crypto';
import { createPrismaClient, insertOutbox } from '@idp/db';
import { newEvent } from '@idp/events';
import { createLogger } from '@idp/logger';
import { createQueueClient } from '@idp/queue';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createEventHandler } from './handler.ts';
import { relayOnce } from './relay.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const url = inject('databaseUrl');
const logger = createLogger({ name: 'pipeline-test', level: 'silent' });
const prisma = createPrismaClient(url);
const queue = createQueueClient({
  connectionString: url,
  logger,
  retry: { limit: 1, delaySeconds: 1, maxDelaySeconds: 1 },
  pollSeconds: 0.5,
});
const OPTIONS = { batchSize: 10, maxAttempts: 3 };
const WAIT = { timeout: 20_000, interval: 250 };

let handled = 0;
beforeAll(async () => {
  await prisma.outboxEvent.deleteMany();
  await queue.start();
  const handle = createEventHandler(prisma, logger);
  await queue.consume(async (payload, context) => {
    handled += 1;
    await handle(payload, context);
  });
});
afterAll(async () => {
  await queue.stop(5000);
  await prisma.$disconnect();
});

const publish = (id: string, envelope: object) => queue.publish(id, envelope);
const audit = (id: string) => prisma.auditEvent.findMany({ where: { id } });

describe('outbox to audit', () => {
  it('turns an event written with a change into an audit entry', async () => {
    const subject = randomUUID();
    const actorId = randomUUID();
    // The way application code will do it: the event commits with the change.
    const id = await prisma.$transaction((tx) =>
      insertOutbox(
        tx,
        newEvent('system.ping', {
          aggregateType: 'system',
          aggregateId: subject,
          payload: { message: 'end to end' },
          actorId,
          correlationId: 'req-e2e',
        }),
      ),
    );

    await expect(relayOnce(prisma, publish, OPTIONS)).resolves.toMatchObject({ published: 1 });

    await vi.waitFor(async () => {
      expect(await audit(id)).toHaveLength(1);
    }, WAIT);
    expect((await audit(id))[0]).toMatchObject({
      actorType: 'user',
      actorId,
      action: 'system.ping',
      subjectId: subject,
      correlationId: 'req-e2e',
      data: { message: 'end to end' },
    });
    expect(
      (await prisma.outboxEvent.findUniqueOrThrow({ where: { id } })).publishedAt,
    ).not.toBeNull();
  });

  it('is harmless when the relay sends an event again after losing its commit', async () => {
    const id = await insertOutbox(
      prisma,
      newEvent('system.ping', {
        aggregateType: 'system',
        aggregateId: randomUUID(),
        payload: { message: 'sent twice' },
      }),
    );
    const before = handled;
    await relayOnce(prisma, publish, OPTIONS);
    await vi.waitFor(async () => {
      expect(await audit(id)).toHaveLength(1);
    }, WAIT);

    // Simulate "the process died after sending but before committing": the row looks unpublished again.
    await prisma.outboxEvent.update({ where: { id }, data: { publishedAt: null } });
    await expect(relayOnce(prisma, publish, OPTIONS)).resolves.toMatchObject({ published: 1 });

    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(await audit(id)).toHaveLength(1); // one audit entry
    expect(handled - before).toBe(1); // and the handler ran once: the queue ignored the second send
  });
});
