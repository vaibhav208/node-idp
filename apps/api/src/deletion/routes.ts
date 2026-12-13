import { appConfigParams, applyRunResponse, appName } from '@idp/contracts';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../errors.ts';
import type { ZodTypeProvider } from '../zod.ts';
import type { DeletionService } from './service.ts';

export interface DeletionRoutesOptions {
  readonly service: DeletionService;
  readonly requireAdmin: preHandlerAsyncHookHandler;
}

/** The app name again, typed by the person deleting it (like GitHub's own delete dialog). */
const confirmQuery = z.object({ confirm: appName });

/** Deleting an app removes its repo, server files and AWS access: admins only. */
export function createDeletionRoutes(options: DeletionRoutesOptions) {
  return function plugin(
    app: FastifyInstance,
    _opts: unknown,
    done: (error?: Error) => void,
  ): void {
    const api = app.withTypeProvider<ZodTypeProvider>();

    api.delete(
      '/apps/:name',
      {
        schema: {
          params: appConfigParams,
          querystring: confirmQuery,
          response: { 202: applyRunResponse },
        },
        preHandler: options.requireAdmin,
      },
      async (request, reply) => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const { name } = request.params;
        if (request.query.confirm !== name) {
          throw new HttpError(400, 'BAD_REQUEST', 'Type the app name to confirm the deletion');
        }
        const started = await options.service.start(name, user.id, request.id);
        if (started === 'running')
          throw new HttpError(409, 'CONFLICT', 'This app is already being deleted');
        if (started === 'blocked')
          throw new HttpError(
            409,
            'CONFLICT',
            'An apply is running for this app; wait for it to finish',
          );
        if (started === 'not_found') throw new HttpError(404, 'NOT_FOUND', 'No such app');
        request.log.info({ app: name }, 'app deletion started');
        return reply.code(202).send(started);
      },
    );

    api.get(
      '/apps/:name/deletion',
      {
        schema: { params: appConfigParams, response: { 200: applyRunResponse } },
        preHandler: options.requireAdmin,
      },
      (request) => {
        const run = options.service.get(request.params.name);
        if (!run) throw new HttpError(404, 'NOT_FOUND', 'No deletion has run for this app');
        return run;
      },
    );
    done();
  };
}
