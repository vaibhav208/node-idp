import type { ErrorCode, ErrorResponse } from '@idp/contracts';
import { RepositoryHostError } from '@idp/domain';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { RequestValidationError } from './zod.ts';

/** Throw from a route for an expected failure; its message is shown to the client. */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;

  constructor(statusCode: number, code: ErrorCode, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

// Fixed client messages per code: Fastify's own messages can echo request
// content (for example a JSON parse error quoting the body), so they are only logged.
const DEFAULTS: Record<number, { code: ErrorCode; message: string }> = {
  400: { code: 'BAD_REQUEST', message: 'Malformed request' },
  401: { code: 'UNAUTHORIZED', message: 'Authentication required' },
  403: { code: 'FORBIDDEN', message: 'Not allowed' },
  404: { code: 'NOT_FOUND', message: 'Not found' },
  405: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed' },
  409: { code: 'CONFLICT', message: 'Conflict' },
  413: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' },
  415: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Unsupported content type' },
  429: { code: 'RATE_LIMITED', message: 'Too many requests' },
};

function body(request: FastifyRequest, code: ErrorCode, message: string): ErrorResponse {
  return { error: { code, message, requestId: request.id } };
}

export function errorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  if (error instanceof RequestValidationError) {
    const context = 'validationContext' in error ? String(error.validationContext) : '';
    request.log.info({ issues: error.issues.length }, 'request validation failed');
    return reply.code(400).send({
      error: {
        ...body(request, 'VALIDATION_FAILED', error.message).error,
        issues: error.issues.map((i) => ({
          path: [context, i.path].filter(Boolean).join('.'),
          message: i.message,
        })),
      },
    });
  }

  if (error instanceof HttpError) {
    return reply.code(error.statusCode).send(body(request, error.code, error.message));
  }

  if (error instanceof RepositoryHostError) {
    // The reason is logged; the client gets a fixed message (no GitHub details).
    request.log.error({ reason: error.reason, err: error }, 'repository host failed');
    return reply.code(502).send(body(request, 'UPSTREAM', 'GitHub could not complete the request'));
  }

  const status =
    'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
  if (status >= 400 && status < 500) {
    const fallback = DEFAULTS[status] ?? { code: 'BAD_REQUEST', message: 'Bad request' };
    request.log.info({ err: error }, 'client error');
    return reply.code(status).send(body(request, fallback.code, fallback.message));
  }

  request.log.error({ err: error }, 'unhandled error');
  return reply.code(500).send(body(request, 'INTERNAL', 'Internal server error'));
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return reply.code(404).send(body(request, 'NOT_FOUND', 'Route not found'));
}
