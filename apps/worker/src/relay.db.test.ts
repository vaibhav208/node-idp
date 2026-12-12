// The outbox relay against a real, freshly migrated database (pnpm test:db).
import { randomUUID } from 'node:crypto';
import { createPrismaClient, insertOutbox } from '@idp/db';
import { newEvent } from '@idp/events';
import type { EventEnvelope } from '@idp/events';
import { afterAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { countParked, relayOnce } from './relay.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const prisma = createPrismaClient(inject('databaseUrl'));
const OPTIONS = { batchSize: 10, maxAttempts: 3 };
/** Clearly in the past: the test machine's clock and the database's can differ by milliseconds. */
const PAST = new Date(Date.now() - 60_000);

beforeEach(async () => {
  await prisma.outboxEvent.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

const ping = (message = 'hello') =>
  insertOutbox(
    prisma,
    newEvent('system.ping', {
      aggregateType: 'system',
      aggregateId: randomUUID(),
      payload: { message },
      correlationId: 'req-1',
    }),
  );

/** A fake publish that records what it was given. */
function recorder(fail?: (envelope: EventEnvelope) => boolean) {
  const sent: EventEnvelope[] = [];
  return {
    sent,
    publish: (_id: string, envelope: EventEnvelope) => {
      if (fail?.(envelope)) return Promise.reject(new Error('queue is down'));
      sent.push(envelope);
      return Promise.resolve('queued');
    },
  };
}

const row = (id: string) => prisma.outboxEvent.findUniqueOrThrow({ where: { id } });

describe('relayOnce', () => {
  it('publishes pending events oldest first and marks them published', async () => {
    const first = await ping('one');
    const second = await ping('two');
    const { sent, publish } = recorder();

    await expect(relayOnce(prisma, publish, OPTIONS)).resolves.toEqual({
      published: 2,
      failed: 0,
      rejected: 0,
    });

    expect(sent.map((e) => e.id)).toEqual([first, second]);
    expect(sent[0]).toMatchObject({
      type: 'system.ping',
      aggregateType: 'system',
      actorId: null,
      correlationId: 'req-1',
      payload: { message: 'one' },
    });
    expect(Date.parse(sent[0]?.occurredAt ?? '')).not.toBeNaN();
    expect((await row(first)).publishedAt).not.toBeNull();

    // Nothing is sent twice.
    const again = recorder();
    await expect(relayOnce(prisma, again.publish, OPTIONS)).resolves.toMatchObject({
      published: 0,
    });
    expect(again.sent).toHaveLength(0);
  });

  it('respects the batch size', async () => {
    for (let i = 0; i < 5; i++) await ping(`e${String(i)}`);
    const { sent, publish } = recorder();
    await expect(relayOnce(prisma, publish, { ...OPTIONS, batchSize: 2 })).resolves.toMatchObject({
      published: 2,
    });
    expect(sent).toHaveLength(2);
  });

  it('treats an already-existing job (duplicate send) as published', async () => {
    const id = await ping();
    await relayOnce(prisma, () => Promise.resolve('duplicate'), OPTIONS);
    expect((await row(id)).publishedAt).not.toBeNull();
  });

  it('backs off after a failed publish, then retries when the delay has passed', async () => {
    const id = await ping();
    const failing = recorder(() => true);

    await expect(relayOnce(prisma, failing.publish, OPTIONS)).resolves.toMatchObject({ failed: 1 });
    const failed = await row(id);
    expect(failed).toMatchObject({ attempts: 1, publishedAt: null, lastError: 'queue is down' });
    expect(failed.availableAt.getTime()).toBeGreaterThan(Date.now() + 1000); // ~2 s ahead

    // Too early: not tried again.
    const early = recorder();
    await relayOnce(prisma, early.publish, OPTIONS);
    expect(early.sent).toHaveLength(0);

    // Once the delay has passed it is retried and succeeds, clearing the error.
    await prisma.outboxEvent.update({ where: { id }, data: { availableAt: PAST } });
    const ok = recorder();
    await expect(relayOnce(prisma, ok.publish, OPTIONS)).resolves.toMatchObject({ published: 1 });
    expect(await row(id)).toMatchObject({ attempts: 1, lastError: null });
  });

  it('doubles the delay with each failure', async () => {
    const id = await ping();
    const delays: number[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      await prisma.outboxEvent.update({ where: { id }, data: { availableAt: PAST } });
      const before = Date.now();
      await relayOnce(prisma, recorder(() => true).publish, { ...OPTIONS, maxAttempts: 10 });
      delays.push(Math.round(((await row(id)).availableAt.getTime() - before) / 1000));
    }
    expect(delays).toEqual([2, 4]);
  });

  it('parks an event after the maximum number of attempts', async () => {
    const id = await ping();
    for (let attempt = 0; attempt < OPTIONS.maxAttempts; attempt++) {
      await prisma.outboxEvent.update({ where: { id }, data: { availableAt: PAST } });
      await relayOnce(prisma, recorder(() => true).publish, OPTIONS);
    }
    expect(await row(id)).toMatchObject({ attempts: 3, publishedAt: null });
    await expect(countParked(prisma, OPTIONS.maxAttempts)).resolves.toBe(1);

    // Even if the publish would work now, a parked event is left for a human.
    await prisma.outboxEvent.update({ where: { id }, data: { availableAt: PAST } });
    const { sent, publish } = recorder();
    await relayOnce(prisma, publish, OPTIONS);
    expect(sent).toHaveLength(0);
  });

  it('parks an event that is not in the catalogue at once, without leaking the payload', async () => {
    const id = await insertOutbox(prisma, {
      aggregateType: 'system',
      aggregateId: randomUUID(),
      eventType: 'system.mystery',
      payload: { secret: 'do-not-store-me' },
      actorId: null,
      correlationId: null,
    });
    const { sent, publish } = recorder();

    await expect(relayOnce(prisma, publish, OPTIONS)).resolves.toEqual({
      published: 0,
      failed: 0,
      rejected: 1,
    });
    expect(sent).toHaveLength(0);
    const parked = await row(id);
    expect(parked).toMatchObject({ attempts: 3, lastError: 'rejected: unknown_type' });
    expect(JSON.stringify(parked.lastError)).not.toContain('do-not-store-me');
  });

  it('parks an event whose payload breaks its schema', async () => {
    const id = await insertOutbox(prisma, {
      aggregateType: 'system',
      aggregateId: randomUUID(),
      eventType: 'system.ping',
      payload: { message: 42 },
      actorId: null,
      correlationId: null,
    });
    await expect(relayOnce(prisma, recorder().publish, OPTIONS)).resolves.toMatchObject({
      rejected: 1,
    });
    expect((await row(id)).lastError).toBe('rejected: invalid_payload');
  });

  it('keeps going when one event fails: the others are still published', async () => {
    await ping('good-1');
    await ping('bad');
    await ping('good-2');
    const { sent, publish } = recorder((e) => e.payload.message === 'bad');
    await expect(relayOnce(prisma, publish, OPTIONS)).resolves.toEqual({
      published: 2,
      failed: 1,
      rejected: 0,
    });
    expect(sent.map((e) => e.payload.message)).toEqual(['good-1', 'good-2']);
  });

  it('sends every event exactly once when two relays run at the same time', async () => {
    for (let i = 0; i < 20; i++) await ping(`e${String(i)}`);
    const sent: string[] = [];
    const slow = async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      sent.push(id);
    };
    const options = { ...OPTIONS, batchSize: 20 };

    const [a, b] = await Promise.all([
      relayOnce(prisma, slow, options),
      relayOnce(prisma, slow, options),
    ]);

    expect(a.published + b.published).toBe(20);
    expect(new Set(sent).size).toBe(20);
    expect(sent).toHaveLength(20);
  });
});
