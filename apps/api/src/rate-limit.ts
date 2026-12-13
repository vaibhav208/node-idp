import { HttpError } from './errors.ts';

export interface RateLimitOptions {
  /** Requests allowed per window per client; 0 turns the limit off. */
  readonly max: number;
  readonly windowMs?: number;
  readonly now?: () => number;
}

/** Paths that must always answer (probes) and never count. */
const EXEMPT = new Set(['/healthz', '/readyz']);

/**
 * A fixed-window limiter per client address, in memory (the API is one process).
 * Sign-in routes get a fifth of the budget, so guessing is slower than browsing.
 * Returns the number of seconds to wait when the client is over the limit, else 0.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? Date.now;
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let lastSweep = now();

  return function check(client: string, path: string): number {
    if (options.max <= 0 || EXEMPT.has(path)) return 0;
    const t = now();
    if (t - lastSweep > windowMs) {
      // Forget finished windows so the map cannot grow without bound.
      for (const [key, bucket] of buckets) if (bucket.resetAt <= t) buckets.delete(key);
      lastSweep = t;
    }
    const strict = path.startsWith('/auth/');
    const limit = strict ? Math.max(1, Math.floor(options.max / 5)) : options.max;
    const key = `${strict ? 'a' : 'g'}:${client}`;
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= t) {
      buckets.set(key, { count: 1, resetAt: t + windowMs });
      return 0;
    }
    bucket.count += 1;
    return bucket.count > limit ? Math.max(1, Math.ceil((bucket.resetAt - t) / 1000)) : 0;
  };
}

export function rateLimitError(retryAfterSeconds: number): HttpError {
  return new HttpError(
    429,
    'RATE_LIMITED',
    `Too many requests. Try again in ${String(retryAfterSeconds)} s.`,
  );
}
