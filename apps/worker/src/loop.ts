import type { Logger } from '@idp/logger';

/** Sleep that ends early when the signal aborts (so shutdown doesn't wait out a poll). */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

export interface LoopOptions {
  readonly pollMs: number;
  readonly batchSize: number;
  /** Runs one relay round and says how many events it handled. */
  readonly round: () => Promise<number>;
  readonly logger: Logger;
  readonly signal: AbortSignal;
}

const MAX_ERROR_WAIT_MS = 10_000;

/**
 * Run rounds until the signal aborts. A full batch means more is waiting, so
 * the next round starts at once; otherwise wait `pollMs`. If a round throws
 * (for example the database is down) log it and wait longer, up to 10 s.
 */
export async function runLoop(options: LoopOptions): Promise<void> {
  let errors = 0;
  while (!options.signal.aborted) {
    let wait = options.pollMs;
    try {
      const handled = await options.round();
      errors = 0;
      if (handled >= options.batchSize) wait = 0;
    } catch (error) {
      errors += 1;
      wait = Math.min(options.pollMs * 2 ** errors, MAX_ERROR_WAIT_MS);
      options.logger.error(
        { err: error, consecutiveErrors: errors, retryInMs: wait },
        'relay round failed',
      );
    }
    if (wait > 0) await sleep(wait, options.signal);
  }
}
