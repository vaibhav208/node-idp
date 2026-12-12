// The event handler against a real database: audit rows, idempotency, refusals.
import { randomUUID } from 'node:crypto';
import { createPrismaClient } from '@idp/db';
import type { EventEnvelope } from '@idp/events';
import { createLogger } from '@idp/logger';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createEventHandler } from './handler.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const prisma = createPrismaClient(inject('databaseUrl'));
const handle = createEventHandler(prisma, createLogger({ name: 'worker-test', level: 'silent' }));
const context = { jobId: 'job-1', attempt: 0, signal: new AbortController().signal };
afterAll(async () => {
  await prisma.$disconnect();
});

const envelope = (over: Partial<EventEnvelope> = {}): EventEnvelope => ({
  id: randomUUID(),
  type: 'system.ping',
  aggregateType: 'system',
  aggregateId: randomUUID(),
  actorId: null,
  correlationId: 'req-9',
  occurredAt: '2026-12-13T08:00:00.000Z',
  payload: { message: 'hello' },
  ...over,
});

const auditRows = (id: string) => prisma.auditEvent.findMany({ where: { id } });

describe('event handler', () => {
  it('records an audited event in audit.events under the event ID', async () => {
    const e = envelope();
    await handle(e, context);

    expect(await auditRows(e.id)).toEqual([
      expect.objectContaining({
        id: e.id,
        actorType: 'system',
        actorId: null,
        action: 'system.ping',
        subjectType: 'system',
        subjectId: e.aggregateId,
        correlationId: 'req-9',
        data: { message: 'hello' },
        occurredAt: new Date('2026-12-13T08:00:00.000Z'),
      }),
    ]);
  });

  it('attributes the audit row to the user who caused the event', async () => {
    const actorId = randomUUID();
    const e = envelope({ actorId });
    await handle(e, context);
    expect((await auditRows(e.id))[0]).toMatchObject({ actorType: 'user', actorId });
  });

  it('leaves exactly one audit row when the same event is delivered twice', async () => {
    const e = envelope();
    await handle(e, context);
    await handle(e, { ...context, attempt: 1 });
    expect(await auditRows(e.id)).toHaveLength(1);
  });

  it.each([
    [{ type: 'system.mystery' }, 'unknown_type'],
    [{ payload: { message: 1 } }, 'invalid_payload'],
    [{ aggregateId: 'nope' }, 'invalid_envelope'],
  ])('refuses %j (%s) so it retries and ends in the dead-letter queue', async (over, reason) => {
    const e = envelope(over);
    await expect(handle(e, context)).rejects.toThrow(`rejected event: ${reason}`);
    expect(await auditRows(e.id)).toHaveLength(0);
  });

  it('refuses something that is not an envelope at all', async () => {
    await expect(handle({ hello: 'world' }, context)).rejects.toThrow('invalid_envelope');
  });
});
