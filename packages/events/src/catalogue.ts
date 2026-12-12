import { z } from 'zod';

/** Dotted lowercase, like audit actions: "system.ping", "app.created". */
export const EVENT_TYPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * Every domain event the platform knows. Adding an event means adding it here
 * with its payload schema; the relay refuses types that aren't listed.
 *
 * - `payload`: validated when the event is created and again before it is handled.
 * - `audit`: the worker also records it in the append-only `audit.events` table.
 *
 * Security-relevant actions (sign-in, role changes) are written to the audit
 * log directly, in the same transaction as the change; they don't go through here.
 */
export const EVENT_CATALOGUE = {
  /** Diagnostic: proves the outbox → queue → handler → audit path works. */
  'system.ping': {
    payload: z.object({ message: z.string().min(1).max(200) }).strict(),
    audit: true,
  },
} as const;

export type EventType = keyof typeof EVENT_CATALOGUE;
export type EventPayload<T extends EventType> = z.output<(typeof EVENT_CATALOGUE)[T]['payload']>;

export const isEventType = (type: string): type is EventType =>
  Object.hasOwn(EVENT_CATALOGUE, type);
