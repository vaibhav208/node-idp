import { applyRunResponse, environmentParams } from '@idp/contracts';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ZodTypeProvider } from '../zod.ts';
import type { ApplyService } from './service.ts';

export interface ApplyRoutesOptions {
  readonly service: ApplyService;
  readonly requireAdmin: preHandlerAsyncHookHandler;
  readonly requireViewer: preHandlerAsyncHookHandler;
}

/** Apply creates AWS resources and pushes code: admins only. */
export function createApplyRoutes(options: ApplyRoutesOptions) {
  return function plugin(
    app: FastifyInstance,
    _opts: unknown,
    done: (error?: Error) => void,
  ): void {
    const api = app.withTypeProvider<ZodTypeProvider>();

    api.post(
      '/apps/:name/environments/:env/apply',
      {
        schema: { params: environmentParams, response: { 202: applyRunResponse } },
        preHandler: options.requireAdmin,
      },
      async (request, reply) => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const { name, env } = request.params;
        const started = await options.service.start(name, env, user.id, request.id);
        if (started === 'running')
          throw new HttpError(409, 'CONFLICT', 'An apply is already running for this environment');
        if (started === 'blocked')
          throw new HttpError(409, 'CONFLICT', 'This app is being deleted');
        if (started === 'not_found')
          throw new HttpError(404, 'NOT_FOUND', 'Save the environment first');
        if (started === 'server_not_ready')
          throw new HttpError(409, 'CONFLICT', 'The server is not ready yet');
        request.log.info({ app: name, environment: env }, 'apply started');
        return reply.code(202).send(started);
      },
    );

    api.get(
      '/apps/:name/environments/:env/apply',
      {
        schema: { params: environmentParams, response: { 200: applyRunResponse } },
        preHandler: options.requireViewer,
      },
      (request) => {
        const run = options.service.get(request.params.name, request.params.env);
        if (!run) throw new HttpError(404, 'NOT_FOUND', 'No apply has run for this environment');
        return run;
      },
    );
    done();
  };
}
