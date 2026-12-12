import { createLogger } from '@idp/logger';
import { describe, expect, it } from 'vitest';
import { runLoop, sleep } from './loop.ts';

const logs: Record<string, unknown>[] = [];
const logger = createLogger({
  name: 'loop-test',
  level: 'debug',
  destination: { write: (line: string) => logs.push(JSON.parse(line) as Record<string, unknown>) },
});

describe('sleep', () => {
  it('waits, and ends early on abort', async () => {
    const controller = new AbortController();
    const started = performance.now();
    const pending = sleep(10_000, controller.signal);
    controller.abort();
    await pending;
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('returns at once when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const started = performance.now();
    await sleep(10_000, controller.signal);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe('runLoop', () => {
  it('runs again at once after a full batch, and waits pollMs after a short one', async () => {
    const controller = new AbortController();
    const times: number[] = [];
    const handledPerRound = [5, 5, 2]; // batch size 5: two full rounds, then a short one
    await runLoop({
      pollMs: 150,
      batchSize: 5,
      logger,
      signal: controller.signal,
      round: () => {
        times.push(performance.now());
        const handled = handledPerRound.shift() ?? 0;
        if (handledPerRound.length === 0)
          setTimeout(() => {
            controller.abort();
          }, 400);
        return Promise.resolve(handled);
      },
    });
    const gaps = times.slice(1).map((t, i) => t - (times[i] ?? 0));
    expect(gaps[0]).toBeLessThan(100); // full batch → immediately
    expect(gaps[1]).toBeLessThan(100);
    expect(gaps[2]).toBeGreaterThanOrEqual(140); // short batch → waits pollMs
  });

  it('survives a failing round, logs it, backs off, and recovers', async () => {
    logs.length = 0;
    const controller = new AbortController();
    let calls = 0;
    await runLoop({
      pollMs: 20,
      batchSize: 5,
      logger,
      signal: controller.signal,
      round: () => {
        calls += 1;
        if (calls <= 2) return Promise.reject(new Error('database is down'));
        if (calls === 4) controller.abort();
        return Promise.resolve(0);
      },
    });
    expect(calls).toBe(4); // two failures did not stop the loop
    const failures = logs.filter((l) => l.msg === 'relay round failed');
    expect(failures.map((f) => f.consecutiveErrors)).toEqual([1, 2]);
    expect(failures.map((f) => f.retryInMs)).toEqual([40, 80]); // doubles
  });

  it('caps the wait after repeated failures at 10 seconds', async () => {
    logs.length = 0;
    const controller = new AbortController();
    const finished = runLoop({
      pollMs: 5000,
      batchSize: 5,
      logger,
      signal: controller.signal,
      round: () => Promise.reject(new Error('still down')),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    await finished;
    expect(logs.find((l) => l.msg === 'relay round failed')?.retryInMs).toBe(10_000);
  });

  it('stops promptly when aborted during a wait', async () => {
    const controller = new AbortController();
    const finished = runLoop({
      pollMs: 60_000,
      batchSize: 5,
      logger,
      signal: controller.signal,
      round: () => Promise.resolve(0),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const started = performance.now();
    controller.abort();
    await finished;
    expect(performance.now() - started).toBeLessThan(500);
  });
});
