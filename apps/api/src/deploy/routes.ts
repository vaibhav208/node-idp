import { environmentParams, environmentResponse, saveEnvironmentRequest } from '@idp/contracts';
import type { EnvironmentResponse, EnvironmentSpec } from '@idp/contracts';
import type { Catalog } from '@idp/pipeline-catalog';
import { generateWorkflow, resolvePipeline } from '@idp/pipeline-engine';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ZodTypeProvider } from '../zod.ts';
import type { DeployStore } from './store.ts';

export interface DeployRoutesOptions {
  readonly store: DeployStore;
  readonly catalog: Catalog;
  /** Where the modules and node-deploy.yml live, e.g. vaibhav208/node-idp. */
  readonly platformRepo: string;
  /** The modules release the generated workflow calls, e.g. modules-v0.2.0. */
  readonly modulesRef: string;
  readonly requireDeveloper: preHandlerAsyncHookHandler;
  readonly requireViewer: preHandlerAsyncHookHandler;
}

/** Deploy directory on the server; one environment of an app per server (the unique key enforces it). */
const deployPathOf = (app: string) => `/var/www/idp/${app}`;

export function createDeployRoutes(options: DeployRoutesOptions) {
  function render(app: string, environment: string, spec: EnvironmentSpec): string {
    return generateWorkflow({
      app,
      steps: spec.pipeline,
      targets: [{ environment, server: spec.server, port: spec.port, memoryMb: spec.memoryMb }],
      platformRepo: options.platformRepo,
      modulesRef: spec.modulesRef,
    });
  }

  return function plugin(
    app: FastifyInstance,
    _opts: unknown,
    done: (error?: Error) => void,
  ): void {
    const api = app.withTypeProvider<ZodTypeProvider>();

    api.put(
      '/apps/:name/environments/:env',
      {
        schema: {
          params: environmentParams,
          body: saveEnvironmentRequest,
          response: { 200: environmentResponse },
        },
        preHandler: options.requireDeveloper,
      },
      async (request): Promise<EnvironmentResponse> => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const { name, env } = request.params;
        const body = request.body;

        const resolved = resolvePipeline(options.catalog, body.pipeline);
        if (!resolved.ok) {
          // Problems name modules and parameters, never values.
          throw new HttpError(
            400,
            'BAD_REQUEST',
            `Invalid pipeline: ${resolved.problems.join('; ')}`,
          );
        }
        const spec: EnvironmentSpec = {
          server: body.server,
          port: body.port,
          memoryMb: body.memoryMb,
          deployPath: deployPathOf(name),
          modulesRef: options.modulesRef,
          pipeline: resolved.steps.map((s) => ({ id: s.id, params: { ...s.params } })),
        };
        const result = await options.store.save({
          appName: name,
          environment: env,
          serverName: body.server,
          spec,
          actorId: user.id,
          correlationId: request.id,
        });
        switch (result.status) {
          case 'no_app':
            throw new HttpError(404, 'NOT_FOUND', 'App not found');
          case 'no_server':
            throw new HttpError(404, 'NOT_FOUND', 'Server not found');
          case 'port_taken':
            throw new HttpError(409, 'CONFLICT', 'That port is already used on this server');
          case 'path_taken':
            throw new HttpError(
              409,
              'CONFLICT',
              'This app already has an environment on that server',
            );
          case 'saved':
            request.log.info(
              { app: name, environment: env, revision: result.revision },
              'spec saved',
            );
            return {
              environment: env,
              revision: result.revision,
              spec,
              workflow: render(name, env, spec),
            };
        }
      },
    );

    api.get(
      '/apps/:name/environments/:env',
      {
        schema: { params: environmentParams, response: { 200: environmentResponse } },
        preHandler: options.requireViewer,
      },
      async (request): Promise<EnvironmentResponse> => {
        const { name, env } = request.params;
        const latest = await options.store.latest(name, env);
        if (!latest) throw new HttpError(404, 'NOT_FOUND', 'Environment not found');
        return {
          environment: env,
          revision: latest.revision,
          spec: latest.spec,
          workflow: render(name, env, latest.spec),
        };
      },
    );
    done();
  };
}
