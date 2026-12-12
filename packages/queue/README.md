# @idp/queue

Thin wrapper around **pg-boss** (queues live in the platform's Postgres, schema `pgboss`, created by pg-boss itself).

```ts
const queue = createQueueClient({ connectionString, logger });
await queue.start();                                  // creates the queues
await queue.consume(async (payload, ctx) => { ... }); // throw to retry
await queue.publish(eventId, envelope);               // 'queued' | 'duplicate'
await queue.deadLetterCount(); await queue.redriveDead();
await queue.stop();
```

- Queues: `domain-events` (5 retries, 5 s first delay, doubling, max 5 min; 120 s per attempt) and `domain-events-dead` (kept 30 days).
- `publish(id, …)` uses `id` as the job ID, so sending the same event twice creates one job.
- `deadLetterCount()` reads the jobs (at most 1000 are counted); pg-boss's `getQueueStats` is a cache refreshed every 60 s.
- `pnpm test:db` runs the tests against real pg-boss on a throwaway database.
