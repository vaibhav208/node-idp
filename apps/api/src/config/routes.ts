import {
  appConfigItemParams,
  pipelineRunsResponse,
  putRuntimeConfigRequest,
  runtimeConfigItemParams,
  runtimeConfigParams,
  runtimeConfigResponse,
  appConfigParams,
  appConfigResponse,
  putAppConfigRequest,
} from '@idp/contracts';
import type { RepositoryHost } from '@idp/domain';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ZodTypeProvider } from '../zod.ts';
import type { RuntimeEnv } from '../deletion/adapters.ts';
import type { ConfigStore } from './store.ts';

export interface ConfigRoutesOptions {
  readonly host: RepositoryHost;
  readonly store: ConfigStore;
  /** Settings for the running app (Parameter Store); the routes exist only when set. */
  readonly runtime?: RuntimeEnv;
  readonly requireDeveloper: preHandlerAsyncHookHandler;
  readonly requireViewer: preHandlerAsyncHookHandler;
}

/** Names the platform manages itself; never listed or editable here. */
const reserved = (name: string) => name.startsWith('IDP_') || name.startsWith('GITHUB_');

/**
 * Optional variables and secrets of an app's repo (used by the pipeline's build job).
 * Secret values go straight to GitHub, encrypted; they are never stored, logged or returned.
 */
export function createConfigRoutes(options: ConfigRoutesOptions) {
  const { host, store } = options;
  async function repo(app: string): Promise<string> {
    const name = await store.repoOf(app);
    if (!name) throw new HttpError(404, 'NOT_FOUND', 'No such app');
    return name;
  }

  return function plugin(
    app: FastifyInstance,
    _opts: unknown,
    done: (error?: Error) => void,
  ): void {
    const api = app.withTypeProvider<ZodTypeProvider>();

    api.get(
      '/apps/:name/config',
      {
        schema: { params: appConfigParams, response: { 200: appConfigResponse } },
        preHandler: options.requireViewer,
      },
      async (request) => {
        const repoName = await repo(request.params.name);
        const [variables, secrets] = await Promise.all([
          host.listVariables(repoName),
          host.listSecretNames(repoName),
        ]);
        return {
          variables: variables.filter((v) => !reserved(v.name)),
          secrets: secrets.filter((n) => !reserved(n)),
        };
      },
    );

    api.get(
      '/apps/:name/runs',
      {
        schema: { params: appConfigParams, response: { 200: pipelineRunsResponse } },
        preHandler: options.requireViewer,
      },
      async (request) => ({ runs: await host.listRuns(await repo(request.params.name), 10) }),
    );

    api.put(
      '/apps/:name/config',
      {
        schema: {
          params: appConfigParams,
          body: putAppConfigRequest,
          response: { 200: appConfigResponse },
        },
        preHandler: options.requireDeveloper,
      },
      async (request) => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const repoName = await repo(request.params.name);
        const { variables, secrets } = request.body;
        if (Object.keys(variables).length > 0) await host.setVariables(repoName, variables);
        if (Object.keys(secrets).length > 0) await host.setSecrets(repoName, secrets);
        await store.record({
          action: 'app.config_changed',
          app: request.params.name,
          actorId: user.id,
          correlationId: request.id,
          data: { variables: Object.keys(variables), secrets: Object.keys(secrets), removed: [] },
        });
        request.log.info(
          {
            app: request.params.name,
            variables: Object.keys(variables),
            secrets: Object.keys(secrets),
          },
          'app config changed',
        );
        const [vars, names] = await Promise.all([
          host.listVariables(repoName),
          host.listSecretNames(repoName),
        ]);
        return {
          variables: vars.filter((v) => !reserved(v.name)),
          secrets: names.filter((n) => !reserved(n)),
        };
      },
    );

    api.delete(
      '/apps/:name/config/:kind/:key',
      {
        schema: { params: appConfigItemParams },
        preHandler: options.requireDeveloper,
      },
      async (request, reply) => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const { name, kind, key } = request.params;
        const repoName = await repo(name);
        if (kind === 'variable') await host.deleteVariable(repoName, key);
        else await host.deleteSecret(repoName, key);
        await store.record({
          action: 'app.config_changed',
          app: name,
          actorId: user.id,
          correlationId: request.id,
          data: { variables: [], secrets: [], removed: [key] },
        });
        return reply.code(204).send();
      },
    );

    const runtime = options.runtime;
    if (runtime) {
      const path = '/apps/:name/environments/:env/runtime-config';
      api.get(
        path,
        {
          schema: { params: runtimeConfigParams, response: { 200: runtimeConfigResponse } },
          preHandler: options.requireViewer,
        },
        async (request) => {
          await repo(request.params.name);
          return { items: await runtime.list(request.params.name, request.params.env) };
        },
      );
      api.put(
        path,
        {
          schema: {
            params: runtimeConfigParams,
            body: putRuntimeConfigRequest,
            response: { 200: runtimeConfigResponse },
          },
          preHandler: options.requireDeveloper,
        },
        async (request) => {
          const user = request.user;
          if (!user) throw new Error('route is missing a requireRole preHandler');
          const { name, env } = request.params;
          await repo(name);
          const { variables, secrets } = request.body;
          await runtime.put(name, env, variables, secrets);
          await store.record({
            action: 'app.config_changed',
            app: name,
            actorId: user.id,
            correlationId: request.id,
            data: {
              variables: Object.keys(variables),
              secrets: Object.keys(secrets),
              removed: [],
              scope: `runtime:${env}`,
            },
          });
          request.log.info(
            { app: name, env, variables: Object.keys(variables), secrets: Object.keys(secrets) },
            'runtime config changed',
          );
          return { items: await runtime.list(name, env) };
        },
      );
      api.delete(
        `${path}/:key`,
        { schema: { params: runtimeConfigItemParams }, preHandler: options.requireDeveloper },
        async (request, reply) => {
          const user = request.user;
          if (!user) throw new Error('route is missing a requireRole preHandler');
          const { name, env, key } = request.params;
          await repo(name);
          await runtime.remove(name, env, key);
          await store.record({
            action: 'app.config_changed',
            app: name,
            actorId: user.id,
            correlationId: request.id,
            data: { variables: [], secrets: [], removed: [key], scope: `runtime:${env}` },
          });
          return reply.code(204).send();
        },
      );
    }
    done();
  };
}
