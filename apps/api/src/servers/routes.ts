import { createServerRequest, serverNameParams, serverSummary } from '@idp/contracts';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ZodTypeProvider } from '../zod.ts';
import type { ServerService } from './service.ts';
import type { ServerStore } from './store.ts';

export interface ServerRoutesOptions {
  readonly store: ServerStore;
  readonly service: ServerService;
  readonly requireAdmin: preHandlerAsyncHookHandler;
}

/** Creating and deleting servers costs money and changes infrastructure: admins only. */
export function createServerRoutes(options: ServerRoutesOptions) {
  return function plugin(
    app: FastifyInstance,
    _opts: unknown,
    done: (error?: Error) => void,
  ): void {
    const api = app.withTypeProvider<ZodTypeProvider>();

    api.post(
      '/servers',
      {
        schema: { body: createServerRequest, response: { 202: serverSummary } },
        preHandler: options.requireAdmin,
      },
      async (request, reply) => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const created = await options.store.create({
          ...request.body,
          actorId: user.id,
          correlationId: request.id,
        });
        if (created === 'exists')
          throw new HttpError(409, 'CONFLICT', 'A server with this name already exists');
        options.service.provision(
          request.body.name,
          request.body.placement,
          request.body.instanceType,
        );
        request.log.info({ server: request.body.name }, 'server creation started');
        return reply.code(202).send(created);
      },
    );

    api.delete(
      '/servers/:name',
      {
        schema: { params: serverNameParams, response: { 202: serverSummary } },
        preHandler: options.requireAdmin,
      },
      async (request, reply) => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const found = await options.store.find(request.params.name);
        if (!found) throw new HttpError(404, 'NOT_FOUND', 'Server not found');
        if (found.environments > 0) {
          throw new HttpError(
            409,
            'CONFLICT',
            'Apps still run on this server; move or remove them first',
          );
        }
        if (!(await options.store.beginDelete(request.params.name, user.id, request.id))) {
          throw new HttpError(409, 'CONFLICT', 'The server is busy or already deleted');
        }
        options.service.destroy(request.params.name);
        request.log.info({ server: request.params.name }, 'server deletion started');
        return reply.code(202).send({ ...found.summary, status: 'deleting' });
      },
    );
    done();
  };
}
