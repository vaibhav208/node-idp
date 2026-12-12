import type { PrismaClient } from '@idp/db';
import { checkEnvelope } from '@idp/events';
import type { EventEnvelope } from '@idp/events';

/** Sends one event to the queue. Resolves for a new job and for one that already exists. */
export type Publish = (id: string, envelope: EventEnvelope) => Promise<unknown>;

export interface RelayOptions {
  readonly batchSize: number;
  /** Failed publishes before an event is parked (never retried until a human resets `attempts`). */
  readonly maxAttempts: number;
}

export interface RelayResult {
  readonly published: number;
  /** Publish failed; will be retried later with backoff. */
  readonly failed: number;
  /** Not a valid catalogue event; parked at once. */
  readonly rejected: number;
}

interface OutboxRow {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: unknown;
  actor_id: string | null;
  correlation_id: string | null;
  occurred_at: Date;
  attempts: number;
}

/** Keep error text short and single-line before it is stored. */
function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : 'unknown error';
  return text.replace(/\s+/g, ' ').slice(0, 300);
}

/**
 * Publish one batch of unpublished events, oldest first.
 *
 * Rows are locked with `FOR UPDATE SKIP LOCKED`, so several workers can relay
 * at the same time without sending an event twice. If the process dies between
 * publishing and committing, the event is sent again later; the queue ignores
 * the second send because the job ID is the event ID. Handlers must still be
 * idempotent: delivery is at least once, and order is not guaranteed across retries.
 */
export function relayOnce(
  prisma: PrismaClient,
  publish: Publish,
  options: RelayOptions,
): Promise<RelayResult> {
  return prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<OutboxRow[]>`
        SELECT id, aggregate_type, aggregate_id, event_type, payload, actor_id,
               correlation_id, occurred_at, attempts
        FROM events.outbox
        WHERE published_at IS NULL AND attempts < ${options.maxAttempts} AND available_at <= now()
        ORDER BY occurred_at, id
        LIMIT ${options.batchSize}
        FOR UPDATE SKIP LOCKED`;

      let published = 0;
      let failed = 0;
      let rejected = 0;
      for (const row of rows) {
        const envelope: EventEnvelope = {
          id: row.id,
          type: row.event_type,
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          actorId: row.actor_id,
          correlationId: row.correlation_id,
          occurredAt: row.occurred_at.toISOString(),
          payload: (row.payload ?? {}) as Record<string, unknown>,
        };

        const check = checkEnvelope(envelope);
        if (!check.ok) {
          // Retrying can't fix it: park it for a human. The reason never includes payload values.
          await tx.$executeRaw`
            UPDATE events.outbox SET attempts = ${options.maxAttempts},
                   last_error = ${`rejected: ${check.reason}`}
            WHERE id = ${row.id}::uuid`;
          rejected += 1;
          continue;
        }

        try {
          await publish(row.id, envelope);
          await tx.$executeRaw`
            UPDATE events.outbox SET published_at = now(), last_error = NULL
            WHERE id = ${row.id}::uuid`;
          published += 1;
        } catch (error) {
          // Exponential backoff: 2, 4, 8 ... seconds, at most 5 minutes.
          await tx.$executeRaw`
            UPDATE events.outbox
            SET attempts = attempts + 1,
                last_error = ${describeError(error)},
                available_at = now() + make_interval(secs => least(power(2, attempts + 1), 300))
            WHERE id = ${row.id}::uuid`;
          failed += 1;
        }
      }
      return { published, failed, rejected };
    },
    { timeout: 30_000 },
  );
}

/** Events the relay has given up on (rejected, or out of attempts). They need a human. */
export async function countParked(prisma: PrismaClient, maxAttempts: number): Promise<number> {
  const rows = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT count(*) AS count FROM events.outbox
    WHERE published_at IS NULL AND attempts >= ${maxAttempts}`;
  return Number(rows[0]?.count ?? 0n);
}
