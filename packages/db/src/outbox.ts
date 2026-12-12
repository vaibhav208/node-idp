import { Prisma } from './generated/prisma/client.ts';
import type { PrismaClient } from './generated/prisma/client.ts';

/** The shape `@idp/events` `newEvent()` returns; kept structural so db doesn't depend on events. */
export interface OutboxInsert {
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly eventType: string;
  readonly payload: object;
  readonly actorId: string | null;
  readonly correlationId: string | null;
}

/** A Prisma client or a transaction client: anything that can run raw SQL. */
export type OutboxWriter = Pick<PrismaClient, '$queryRaw'>;

/**
 * Write a domain event to the outbox. Call it with the transaction client of the
 * change that causes the event, so both commit or neither does; the worker
 * publishes it afterwards. Returns the event ID.
 *
 * Raw SQL on purpose: `occurred_at` and `available_at` must be stamped by the
 * database clock. Prisma's `@default(now())` is filled in by the client, and the
 * relay compares `available_at` with the database's own `now()`, so even a few
 * milliseconds of drift between the two would hide a fresh event.
 *
 * @example
 *   await prisma.$transaction(async (tx) => {
 *     await tx.application.create({ ... });
 *     await insertOutbox(tx, newEvent('app.created', { ... }));
 *   });
 */
export async function insertOutbox(db: OutboxWriter, event: OutboxInsert): Promise<string> {
  const payload = JSON.stringify(event.payload);
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    INSERT INTO events.outbox
      (aggregate_type, aggregate_id, event_type, payload, actor_id, correlation_id)
    VALUES
      (${event.aggregateType}, ${event.aggregateId}::uuid, ${event.eventType}, ${payload}::jsonb,
       ${event.actorId}::uuid, ${event.correlationId})
    RETURNING id::text AS id`);
  const row = rows[0];
  if (!row) throw new Error('outbox insert returned no row');
  return row.id;
}
