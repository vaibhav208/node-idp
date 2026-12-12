# @idp/worker

Background process on **pg-boss**: it moves domain events from the transactional outbox to handlers, with retries and a dead-letter queue (D6, D31).

```bash
pnpm db:up && pnpm db:migrate
pnpm start:worker                    # or: pnpm dev:worker (restarts on file changes)
pnpm worker:ping "hello"             # queue a system.ping, watch it reach audit.events
```

## How an event travels

```
change + insertOutbox(tx, newEvent(...))   one transaction, in api / worker / tf-runner
        │
        ▼  events.outbox  (published_at is null)
relay   ── every OUTBOX_POLL_MS, locks a batch (FOR UPDATE SKIP LOCKED), checks each event against the catalogue
        │    ├─ publish fails → attempts + 1, retry after 2, 4, 8 … s (max 5 min), last_error stored
        │    ├─ not in the catalogue / bad payload → parked at once ("rejected: <reason>", never the payload)
        │    └─ attempts reach OUTBOX_MAX_ATTEMPTS → parked
        ▼  pg-boss queue "domain-events"   (job ID = event ID, so a second send is ignored)
handler ── retries with backoff (5 times), then → queue "domain-events-dead"
        ▼
audit.events   (row ID = event ID, duplicates skipped)
```

- **Delivery is at least once and order is not guaranteed across retries.** Handlers must be idempotent; the audit handler is.
- **The database clock stamps outbox times.** `insertOutbox` uses raw SQL because Prisma's `@default(now())` is filled in by the client, and a few milliseconds of drift would hide a fresh event from the relay.
- **Parked and dead-lettered events need a human.** The worker logs `events need attention` (WARN) once a minute while any exist. After fixing the cause: reset a parked row with `UPDATE events.outbox SET attempts = 0, available_at = now() WHERE id = '…'`, or move dead-lettered jobs back with `queue.redriveDead()`.
- **Security events** (sign-in, role changes) are written to `audit.events` directly in their own transaction (D30), not through here.
- Several workers can run side by side: row locks keep the relay from sending an event twice.
- On SIGINT/SIGTERM the worker stops the relay, lets running handlers finish, and closes its connections.

## Settings (`.env`)

`OUTBOX_POLL_MS` (1000), `OUTBOX_BATCH_SIZE` (50), `OUTBOX_MAX_ATTEMPTS` (10), plus `LOG_LEVEL` and the `POSTGRES_*` keys. Only these keys are read.

## Layout

| File | Contents |
|---|---|
| `src/main.ts` | Config, queue, relay loop, handler, signals |
| `src/relay.ts` | `relayOnce`, `countParked` |
| `src/handler.ts` | `createEventHandler`: validates, writes the audit row |
| `src/loop.ts` | `runLoop` (poll, back off when a round fails) and `sleep` |
| `src/emit-ping.ts` | `pnpm worker:ping`: queue a `system.ping` |
| `*.db.test.ts` | Tests on a throwaway database and real pg-boss (`pnpm test:db`) |
