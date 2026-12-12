// The queue client against real pg-boss on a throwaway database (pnpm test:db).
import { randomUUID } from 'node:crypto';
import { createLogger } from '@idp/logger';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createQueueClient } from './queue.ts';
import type { JobContext } from './queue.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const queue = createQueueClient({
  connectionString: inject('databaseUrl'),
  logger: createLogger({ name: 'queue-test', level: 'silent' }),
  retry: { limit: 1, delaySeconds: 1, maxDelaySeconds: 1 },
  pollSeconds: 0.5,
});

/** One handler for the whole file; each test installs its own behaviour per payload `name`. */
type Behaviour = (payload: { name: string }, context: JobContext) => Promise<void>;
const behaviours = new Map<string, Behaviour>();
const seen: { name: string; attempt: number }[] = [];

beforeAll(async () => {
  await queue.start();
  await queue.consume(async (payload, context) => {
    const typed = payload as { name: string };
    seen.push({ name: typed.name, attempt: context.attempt });
    const behaviour = behaviours.get(typed.name);
    if (!behaviour) throw new Error(`no behaviour for ${typed.name}`);
    await behaviour(typed, context);
  });
});

afterAll(async () => {
  await queue.stop(5000);
});

/** vi.waitFor's default (1 s) is shorter than a retry delay plus polling. */
const WAIT = { timeout: 20_000, interval: 250 };
const runs = (name: string) => seen.filter((s) => s.name === name);

describe('queue', () => {
  it('delivers a published payload to the handler once', async () => {
    behaviours.set('ok', () => Promise.resolve());
    await expect(queue.publish(randomUUID(), { name: 'ok' })).resolves.toBe('queued');
    await vi.waitFor(() => {
      expect(runs('ok')).toEqual([{ name: 'ok', attempt: 0 }]);
    });
  });

  it('creates one job when the same ID is published twice', async () => {
    behaviours.set('dup', () => Promise.resolve());
    const id = randomUUID();
    await expect(queue.publish(id, { name: 'dup' })).resolves.toBe('queued');
    await expect(queue.publish(id, { name: 'dup' })).resolves.toBe('duplicate');
    await vi.waitFor(() => {
      expect(runs('dup')).toHaveLength(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 1500)); // no second delivery follows
    expect(runs('dup')).toHaveLength(1);
  });

  it('retries a failed job, and the attempt number goes up', async () => {
    behaviours.set('flaky', (_, { attempt }) =>
      attempt === 0 ? Promise.reject(new Error('first try fails')) : Promise.resolve(),
    );
    await queue.publish(randomUUID(), { name: 'flaky' });
    await vi.waitFor(() => {
      expect(runs('flaky').map((r) => r.attempt)).toEqual([0, 1]);
    }, WAIT);
  });

  it('moves a job that fails every retry to the dead-letter queue, and redrives it', async () => {
    const before = await queue.deadLetterCount();
    behaviours.set('doomed', () => Promise.reject(new Error('always fails')));
    await queue.publish(randomUUID(), { name: 'doomed' });

    await vi.waitFor(async () => {
      expect(await queue.deadLetterCount()).toBe(before + 1);
    }, WAIT);
    expect(runs('doomed').map((r) => r.attempt)).toEqual([0, 1]); // 1 try + limit 1 retry

    // After the cause is fixed, redrive puts it back and it succeeds.
    behaviours.set('doomed', () => Promise.resolve());
    await expect(queue.redriveDead()).resolves.toBeGreaterThanOrEqual(1);
    await vi.waitFor(() => {
      expect(runs('doomed').length).toBeGreaterThan(2);
    }, WAIT);
  });
});
