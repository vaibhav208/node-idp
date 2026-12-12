import type { Logger } from '@idp/logger';
import { PgBoss } from 'pg-boss';

export const QUEUES = {
  /** Domain events from the outbox, waiting for handlers. */
  domainEvents: 'domain-events',
  /** Events that failed every retry; kept for a human, redrive after fixing the cause. */
  domainEventsDead: 'domain-events-dead',
} as const;

export interface RetryPolicy {
  /** Retries after the first failure. */
  readonly limit: number;
  /** First retry delay; doubles each time (with jitter) up to `maxDelaySeconds`. */
  readonly delaySeconds: number;
  readonly maxDelaySeconds: number;
}

/** deadLetterCount() reports at most this many ("at least N"). */
const DEAD_COUNT_LIMIT = 1000;

export const DEFAULT_RETRY: RetryPolicy = { limit: 5, delaySeconds: 5, maxDelaySeconds: 300 };

export interface QueueOptions {
  readonly connectionString: string;
  readonly logger: Logger;
  readonly retry?: RetryPolicy;
  /** How often workers look for jobs. pg-boss minimum is 0.5. Default 2. */
  readonly pollSeconds?: number;
}

export interface JobContext {
  readonly jobId: string;
  /** 0 on the first try. */
  readonly attempt: number;
  readonly signal: AbortSignal;
}

export type PublishResult = 'queued' | 'duplicate';

export interface QueueClient {
  /** Connect, create pg-boss's own schema if needed, and create the queues. */
  start(): Promise<void>;
  /** Stop taking jobs, let running handlers finish (up to `timeoutMs`), close connections. */
  stop(timeoutMs?: number): Promise<void>;
  /**
   * Queue a payload. `id` (a UUID) is the job ID, so publishing the same
   * event twice (a relay that crashed after sending) creates one job.
   */
  publish(id: string, payload: object): Promise<PublishResult>;
  /** Handle events one at a time. Throwing retries the job; after the last retry it goes to the dead-letter queue. */
  consume(handler: (payload: object, context: JobContext) => Promise<void>): Promise<void>;
  /** Jobs waiting in the dead-letter queue (at most 1000 are counted). */
  deadLetterCount(): Promise<number>;
  /** Move every dead-lettered job back to the events queue; returns how many. */
  redriveDead(): Promise<number>;
}

/** pg-boss on the platform's Postgres: retries with backoff, then a dead-letter queue. */
export function createQueueClient(options: QueueOptions): QueueClient {
  const retry = options.retry ?? DEFAULT_RETRY;
  const boss = new PgBoss({
    connectionString: options.connectionString,
    application_name: 'idp-queue',
  });
  boss.on('error', (error) => {
    options.logger.error({ err: error }, 'queue error');
  });
  boss.on('warning', (warning) => {
    options.logger.warn({ warning: warning.message }, 'queue warning');
  });

  return {
    async start() {
      await boss.start({ attempts: 5 });
      // The dead-letter queue must exist before the queue that points at it.
      await boss.createQueue(QUEUES.domainEventsDead, {
        retryLimit: 0,
        retentionSeconds: 30 * 86_400,
        deleteAfterSeconds: 30 * 86_400,
      });
      await boss.createQueue(QUEUES.domainEvents, {
        retryLimit: retry.limit,
        retryDelay: retry.delaySeconds,
        retryBackoff: true,
        retryDelayMax: retry.maxDelaySeconds,
        expireInSeconds: 120,
        deadLetter: QUEUES.domainEventsDead,
      });
    },

    async stop(timeoutMs = 30_000) {
      await boss.stop({ graceful: true, timeout: timeoutMs });
    },

    async publish(id, payload) {
      const created = await boss.send(QUEUES.domainEvents, payload, { id });
      return created === null ? 'duplicate' : 'queued';
    },

    async consume(handler) {
      await boss.work<object>(
        QUEUES.domainEvents,
        { pollingIntervalSeconds: options.pollSeconds ?? 2, batchSize: 1 },
        async (jobs) => {
          for (const job of jobs) {
            await handler(job.data, {
              jobId: job.id,
              attempt: job.retryCount,
              signal: job.signal,
            });
          }
        },
      );
    },

    async deadLetterCount() {
      // Counted from the jobs themselves: getQueueStats is a cache refreshed only every 60 s.
      const jobs = await boss.findJobs(QUEUES.domainEventsDead, { limit: DEAD_COUNT_LIMIT });
      return jobs.length;
    },

    redriveDead() {
      return boss.redrive(QUEUES.domainEventsDead);
    },
  };
}
