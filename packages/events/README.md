# @idp/events

The catalogue of **domain events** and the shape of the transactional outbox.

- `EVENT_CATALOGUE`: every event type (`dotted.lowercase`) with its Zod payload schema and whether the worker also audits it. Today: `system.ping`. Add an event here before using it; the relay parks unknown types.
- `newEvent(type, { aggregateType, aggregateId, payload, actorId?, correlationId? })`: validates and returns an outbox row.
- `checkEnvelope(raw)`: used by the relay and the handler; the reason never includes payload values.
- Write the row in the same transaction as the change: `await insertOutbox(tx, newEvent(...))` (`@idp/db`).

See `apps/worker/README.md` for how events are relayed and handled.
