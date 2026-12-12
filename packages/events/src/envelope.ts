import { z } from 'zod';
import { EVENT_CATALOGUE, EVENT_TYPE, isEventType } from './catalogue.ts';
import type { EventPayload, EventType } from './catalogue.ts';

/** What the worker sends through the queue and hands to handlers. */
export const eventEnvelope = z.object({
  id: z.uuid(),
  type: z.string().regex(EVENT_TYPE),
  aggregateType: z.string().min(1).max(64),
  aggregateId: z.uuid(),
  actorId: z.uuid().nullable(),
  correlationId: z.string().max(128).nullable(),
  occurredAt: z.iso.datetime(),
  payload: z.record(z.string(), z.unknown()),
});
export type EventEnvelope = z.output<typeof eventEnvelope>;

/** A new event, shaped like a row of `events.outbox` (id and times come from the database). */
export interface NewOutboxEvent<T extends EventType = EventType> {
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly eventType: T;
  readonly payload: EventPayload<T>;
  readonly actorId: string | null;
  readonly correlationId: string | null;
}

export interface NewEventInput<T extends EventType> {
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: EventPayload<T>;
  readonly actorId?: string | null;
  readonly correlationId?: string | null;
}

/** Validate and shape an event for the outbox. Throws a ZodError if the payload is wrong. */
export function newEvent<T extends EventType>(type: T, input: NewEventInput<T>): NewOutboxEvent<T> {
  const payload = EVENT_CATALOGUE[type].payload.parse(input.payload) as EventPayload<T>;
  z.uuid().parse(input.aggregateId);
  return {
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    eventType: type,
    payload,
    actorId: input.actorId ?? null,
    correlationId: input.correlationId ?? null,
  };
}

export type EventCheck =
  | { readonly ok: true; readonly type: EventType; readonly audit: boolean }
  | {
      readonly ok: false;
      readonly reason: 'unknown_type' | 'invalid_payload' | 'invalid_envelope';
    };

/**
 * Check an envelope against the catalogue: the type must be known and the
 * payload must match its schema. Reasons never include payload values.
 */
export function checkEnvelope(raw: unknown): EventCheck {
  const envelope = eventEnvelope.safeParse(raw);
  if (!envelope.success) return { ok: false, reason: 'invalid_envelope' };
  const { type, payload } = envelope.data;
  if (!isEventType(type)) return { ok: false, reason: 'unknown_type' };
  const definition = EVENT_CATALOGUE[type];
  if (!definition.payload.safeParse(payload).success) {
    return { ok: false, reason: 'invalid_payload' };
  }
  return { ok: true, type, audit: definition.audit };
}
