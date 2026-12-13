import {
  appLogsQuery,
  appLogsResponse,
  appStatusResponse,
  environmentParams,
  rollbackRequest,
  rollbackResponse,
} from '@idp/contracts';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ZodTypeProvider } from '../zod.ts';
import type { OperateService } from './service.ts';

export interface OperateRoutesOptions {
  readonly service: OperateService;
  readonly requireAdmin: preHandlerAsyncHookHandler;
  readonly requireDeveloper: preHandlerAsyncHookHandler;
  readonly requireViewer: preHandlerAsyncHookHandler;
}

/** Day-two operations on a running app: is it up, and roll it back (admins). */
export function createOperateRoutes(options: OperateRoutesOptions) {
  return function plugin(
    app: FastifyInstance,
    _opts: unknown,
    done: (error?: Error) => void,
  ): void {
    const api = app.withTypeProvider<ZodTypeProvider>();

    api.get(
      '/apps/:name/environments/:env/status',
      {
        schema: { params: environmentParams, response: { 200: appStatusResponse } },
        preHandler: options.requireViewer,
      },
      async (request) => {
        const result = await options.service.status(request.params.name, request.params.env);
        if (result === 'not_found') throw new HttpError(404, 'NOT_FOUND', 'No such environment');
        return result;
      },
    );

    // Logs can contain whatever the app prints, so they are for developers and up.
    api.get(
      '/apps/:name/environments/:env/logs',
      {
        schema: {
          params: environmentParams,
          querystring: appLogsQuery,
          response: { 200: appLogsResponse },
        },
        preHandler: options.requireDeveloper,
      },
      async (request) => {
        const result = await options.service.logs(
          request.params.name,
          request.params.env,
          request.query.lines,
        );
        if (result === 'not_found') throw new HttpError(404, 'NOT_FOUND', 'No such environment');
        if (result === 'server_not_ready')
          throw new HttpError(409, 'CONFLICT', 'The server is not ready');
        if (result === 'unavailable')
          throw new HttpError(404, 'NOT_FOUND', 'Reading logs is not available');
        return result;
      },
    );

    api.post(
      '/apps/:name/environments/:env/rollback',
      {
        schema: {
          params: environmentParams,
          body: rollbackRequest,
          response: { 200: rollbackResponse },
        },
        preHandler: options.requireAdmin,
      },
      async (request) => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const { name, env } = request.params;
        const result = await options.service.rollback(
          name,
          env,
          request.body.toSha,
          user.id,
          request.id,
        );
        if (result === 'busy')
          throw new HttpError(
            409,
            'CONFLICT',
            'An apply, delete or rollback is running on this app',
          );
        if (result === 'not_found') throw new HttpError(404, 'NOT_FOUND', 'No such environment');
        if (result === 'server_not_ready')
          throw new HttpError(409, 'CONFLICT', 'The server is not ready');
        request.log.info({ app: name, environment: env, toSha: result.toSha }, 'rolled back');
        return result;
      },
    );
    done();
  };
}
