import { z } from 'zod';

/** Stable, machine-readable error codes returned by the API. */
export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'CONFLICT',
  'RATE_LIMITED',
  'NOT_READY',
  'UPSTREAM',
  'INTERNAL',
] as const;
export const errorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCode>;

/** One problem with the request input; `path` points at the field (never echoes its value). */
export const validationIssue = z.object({
  path: z.string(),
  message: z.string(),
});
export type ValidationIssue = z.infer<typeof validationIssue>;

/** Body of every non-2xx response. */
export const errorResponse = z.object({
  error: z.object({
    code: errorCode,
    message: z.string(),
    requestId: z.string(),
    issues: z.array(validationIssue).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponse>;
