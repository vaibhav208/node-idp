import type { PrismaClient } from '@idp/db';
import { checkEnvelope, isEventType } from '@idp/events';
import type { EventEnvelope } from '@idp/events';
import { withLogContext } from '@idp/logger';
import type { Logger } from '@idp/logger';
import type { JobContext } from '@idp/queue';
import type { WorkerMetrics } from './metrics.ts';

/**
 * Handle one domain event from the queue.
 *
 * Idempotent: the audit row uses the event's ID as its own ID and duplicates
 * are skipped, so a redelivered event leaves exactly one audit entry.
 */
export function createEventHandler(
  prisma: PrismaClient,
  logger: Logger,
  metrics?: Pick<WorkerMetrics, 'eventHandled'>,
) {
  return async function handle(payload: object, context: JobContext): Promise<void> {
    try {
      await processEvent(payload, context);
    } catch (error) {
      metrics?.eventHandled(eventType(payload), 'error');
      throw error;
    }
  };

  /** Only catalogue types become metric attributes: anything else is "unknown", so the label set stays small. */
  function eventType(payload: object): string {
    const type = (payload as { type?: unknown }).type;
    return typeof type === 'string' && isEventType(type) ? type : 'unknown';
  }

  async function processEvent(payload: object, context: JobContext): Promise<void> {
    const check = checkEnvelope(payload);
    if (!check.ok) {
      // Version skew or a bug: fail so it retries and ends in the dead-letter queue, visible to a human.
      throw new Error(`rejected event: ${check.reason}`);
    }
    const envelope = payload as EventEnvelope;

    await withLogContext({ correlationId: envelope.correlationId ?? envelope.id }, async () => {
      if (check.audit) {
        await prisma.auditEvent.createMany({
          data: [
            {
              id: envelope.id,
              occurredAt: new Date(envelope.occurredAt),
              actorType: envelope.actorId ? 'user' : 'system',
              actorId: envelope.actorId,
              action: envelope.type,
              subjectType: envelope.aggregateType,
              subjectId: envelope.aggregateId,
              correlationId: envelope.correlationId,
              data: envelope.payload as Record<string, string>,
            },
          ],
          skipDuplicates: true,
        });
      }
      logger.info(
        {
          eventId: envelope.id,
          type: envelope.type,
          attempt: context.attempt,
          audited: check.audit,
        },
        'event handled',
      );
      metrics?.eventHandled(envelope.type, 'ok');
    });
  }
}
