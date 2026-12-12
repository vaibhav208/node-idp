import { z } from 'zod';

/** GET /healthz: the process is up (no dependencies checked). */
export const healthResponse = z.object({
  status: z.literal('ok'),
  service: z.literal('api'),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
});
export type HealthResponse = z.infer<typeof healthResponse>;

export const checkStatus = z.enum(['ok', 'fail']);

/** GET /readyz: dependencies the API needs to serve traffic. 200 when ready, 503 otherwise. */
export const readinessResponse = z.object({
  status: z.enum(['ready', 'not_ready']),
  checks: z.object({
    database: checkStatus,
  }),
});
export type ReadinessResponse = z.infer<typeof readinessResponse>;
