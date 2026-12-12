// insertOutbox against a real database: the event commits or rolls back with the caller's change.
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createPrismaClient } from './client.ts';
import { insertOutbox } from './outbox.ts';

const prisma = createPrismaClient(inject('databaseUrl'));
afterAll(async () => {
  await prisma.$disconnect();
});

const event = (aggregateId = randomUUID()) => ({
  aggregateType: 'system',
  aggregateId,
  eventType: 'system.ping',
  payload: { message: 'hello' },
  actorId: null,
  correlationId: 'req-1',
});

describe('insertOutbox', () => {
  it('writes an unpublished event and returns its ID', async () => {
    const aggregateId = randomUUID();
    const id = await insertOutbox(prisma, event(aggregateId));
    await expect(prisma.outboxEvent.findUnique({ where: { id } })).resolves.toMatchObject({
      aggregateId,
      eventType: 'system.ping',
      payload: { message: 'hello' },
      correlationId: 'req-1',
      publishedAt: null,
      attempts: 0,
    });
  });

  it('is available to the relay at once: times come from the database clock, not the client', async () => {
    const id = await insertOutbox(prisma, event());
    // Compared inside Postgres, the way the relay does: never in the future, even right after insert.
    const rows = await prisma.$queryRaw<{ ready: boolean }[]>`
      SELECT available_at <= now() AND occurred_at <= now() AS ready FROM events.outbox WHERE id = ${id}::uuid`;
    expect(rows[0]?.ready).toBe(true);
  });

  it('records who caused the event', async () => {
    const actorId = randomUUID();
    const id = await insertOutbox(prisma, { ...event(), actorId });
    await expect(prisma.outboxEvent.findUnique({ where: { id } })).resolves.toMatchObject({
      actorId,
    });
  });

  it('commits with the surrounding transaction', async () => {
    const aggregateId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await insertOutbox(tx, event(aggregateId));
    });
    await expect(prisma.outboxEvent.count({ where: { aggregateId } })).resolves.toBe(1);
  });

  it('rolls back with the surrounding transaction (no event without its change)', async () => {
    const aggregateId = randomUUID();
    await expect(
      prisma.$transaction(async (tx) => {
        await insertOutbox(tx, event(aggregateId));
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    await expect(prisma.outboxEvent.count({ where: { aggregateId } })).resolves.toBe(0);
  });
});
