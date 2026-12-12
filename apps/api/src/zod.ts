// Zod schemas as Fastify route schemas: request validation, response
// serialization (responses must match the contract), and handler types.
import type {
  FastifySchemaCompiler,
  FastifySerializerCompiler,
  FastifyTypeProvider,
} from 'fastify';
import type { z } from 'zod';

/** Thrown for invalid request input; turned into a 400 VALIDATION_FAILED response. */
export class RequestValidationError extends Error {
  readonly statusCode = 400;
  readonly issues: readonly { path: string; message: string }[];

  constructor(error: z.ZodError) {
    super('Request validation failed');
    this.name = 'RequestValidationError';
    // Paths and messages only: never the rejected values.
    this.issues = error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
  }
}

export interface ZodTypeProvider extends FastifyTypeProvider {
  validator: this['schema'] extends z.ZodType ? z.output<this['schema']> : unknown;
  serializer: this['schema'] extends z.ZodType ? z.input<this['schema']> : unknown;
}

export const validatorCompiler: FastifySchemaCompiler<z.ZodType> =
  ({ schema }) =>
  (data) => {
    const result = schema.safeParse(data);
    return result.success
      ? { value: result.data }
      : { error: new RequestValidationError(result.error) };
  };

export const serializerCompiler: FastifySerializerCompiler<z.ZodType> =
  ({ schema }) =>
  (data) =>
    JSON.stringify(schema.parse(data));
