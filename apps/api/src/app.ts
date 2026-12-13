import { randomUUID } from 'node:crypto';
import fastifyCookie from '@fastify/cookie';
import { healthResponse, readinessResponse } from '@idp/contracts';
import type { ReadinessResponse } from '@idp/contracts';
import { withLogContext } from '@idp/logger';
import type { Logger } from '@idp/logger';
import type { Meter } from '@idp/telemetry';
import Fastify, { LogController } from 'fastify';
import { createAppRoutes } from './apps/routes.ts';
import type { AppRoutesOptions } from './apps/routes.ts';
import { createDeletionRoutes } from './deletion/routes.ts';
import type { DeletionRoutesOptions } from './deletion/routes.ts';
import { createConfigRoutes } from './config/routes.ts';
import type { ConfigRoutesOptions } from './config/routes.ts';
import { createApplyRoutes } from './apply/routes.ts';
import { createRateLimiter, rateLimitError } from './rate-limit.ts';
import { createOperateRoutes } from './operate/routes.ts';
import type { OperateRoutesOptions } from './operate/routes.ts';
import type { ApplyRoutesOptions } from './apply/routes.ts';
import { createAuth } from './auth/routes.ts';
import { createServerRoutes } from './servers/routes.ts';
import type { ServerRoutesOptions } from './servers/routes.ts';
import { createDeployRoutes } from './deploy/routes.ts';
import type { DeployRoutesOptions } from './deploy/routes.ts';
import type { AuthOptions } from './auth/routes.ts';
import { errorHandler, notFoundHandler } from './errors.ts';
import { serializerCompiler, validatorCompiler } from './zod.ts';
import type { ZodTypeProvider } from './zod.ts';

export interface AppOptions {
  readonly logger: Logger;
  readonly version: string;
  /** Resolves when the database answers (e.g. SELECT 1); rejects otherwise. */
  readonly checkDatabase: () => Promise<void>;
  /** How long /readyz waits for each check. */
  readonly readinessTimeoutMs?: number;
  /** Sign-in, sessions and roles. */
  readonly auth: AuthOptions;
  /** OpenTelemetry meter; request metrics are recorded when set. */
  readonly meter?: Meter;
  /** Creating apps from ZIP uploads. */
  readonly apps?: Omit<AppRoutesOptions, 'requireDeveloper' | 'requireViewer'>;
  /** Optional variables and secrets of an app's repo. */
  readonly config?: Omit<ConfigRoutesOptions, 'requireDeveloper' | 'requireViewer'>;
  /** Deleting apps with a backup (admins). */
  readonly deletion?: Omit<DeletionRoutesOptions, 'requireAdmin'>;
  /** Apply: create access and routes, push the workflow (admins). */
  readonly apply?: Omit<ApplyRoutesOptions, 'requireAdmin' | 'requireViewer'>;
  /** Use X-Forwarded-For for the client address (API behind the ALB only). */
  readonly trustProxy?: boolean;
  /** Requests per minute per client address (0 or unset = off). */
  readonly rateLimitPerMin?: number;
  /** Status and rollback of running apps. */
  readonly operate?: Omit<
    OperateRoutesOptions,
    'requireAdmin' | 'requireDeveloper' | 'requireViewer'
  >;
  /** Creating and deleting servers (admins). */
  readonly servers?: Omit<ServerRoutesOptions, 'requireAdmin'>;
  /** Deploy settings per environment (needs the pipeline catalogue). */
  readonly deploy?: Omit<DeployRoutesOptions, 'requireDeveloper' | 'requireViewer'>;
}

/** Incoming X-Request-Id values are reused only if they look like an ID (no log injection). */
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

async function probe(check: () => Promise<void>, timeoutMs: number): Promise<'ok' | 'fail'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`check timed out after ${String(timeoutMs)} ms`));
        }, timeoutMs);
      }),
    ]);
    return 'ok';
  } catch {
    return 'fail';
  } finally {
    clearTimeout(timer);
  }
}

/** The API without listening, so tests can use `app.inject()`. */
export function buildApp(options: AppOptions) {
  const started = performance.now();
  const app = Fastify({
    loggerInstance: options.logger,
    requestIdHeader: false,
    trustProxy: options.trustProxy === true,
    // Fastify's own request log lines label the ID "requestId", like our log context.
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
    genReqId: (req) => {
      const header = req.headers['x-request-id'];
      return typeof header === 'string' && REQUEST_ID.test(header) ? header : randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  // Echo the request ID, and make it part of every log line written while
  // this request is handled (also by code that doesn't get request.log).
  app.addHook('onRequest', (request, reply, done) => {
    void reply.header('x-request-id', request.id);
    withLogContext({ requestId: request.id }, done);
  });

  // Per-client request budget (before any route work, including auth lookups).
  if (options.rateLimitPerMin) {
    const check = createRateLimiter({ max: options.rateLimitPerMin });
    app.addHook('onRequest', (request, reply, done) => {
      const wait = check(request.ip, request.url.split('?')[0] ?? '');
      if (wait > 0) {
        void reply.header('retry-after', String(wait));
        done(rateLimitError(wait));
        return;
      }
      done();
    });
  }

  // Request duration, labelled by route pattern (never the raw URL, which can hold IDs).
  const meter = options.meter;
  if (meter) {
    const duration = meter.createHistogram('http.server.request.duration', {
      unit: 's',
      description: 'Duration of handled HTTP requests',
      advice: { explicitBucketBoundaries: [0.005, 0.025, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] },
    });
    app.addHook('onResponse', (request, reply, done) => {
      duration.record(reply.elapsedTime / 1000, {
        'http.request.method': request.method,
        'http.route': request.routeOptions.url ?? 'unmatched',
        'http.response.status_code': reply.statusCode,
      });
      done();
    });
  }

  // Auth: cookies are parsed for every route, state-changing requests must be
  // same-origin, and routes opt in to a role with `auth.requireRole(role)`.
  const auth = createAuth(options.auth);
  app.decorateRequest('user', null);
  app.addHook('onRequest', auth.sameOriginOnly);
  void app.register(fastifyCookie, { secret: auth.cookieSecret });
  void app.register(auth.plugin);
  if (options.config) {
    void app.register(
      createConfigRoutes({
        ...options.config,
        requireDeveloper: auth.requireRole('developer'),
        requireViewer: auth.requireRole('viewer'),
      }),
    );
  }
  if (options.deletion) {
    void app.register(
      createDeletionRoutes({ ...options.deletion, requireAdmin: auth.requireRole('admin') }),
    );
  }
  if (options.apply) {
    void app.register(
      createApplyRoutes({
        ...options.apply,
        requireAdmin: auth.requireRole('admin'),
        requireViewer: auth.requireRole('viewer'),
      }),
    );
  }
  if (options.operate) {
    void app.register(
      createOperateRoutes({
        ...options.operate,
        requireAdmin: auth.requireRole('admin'),
        requireDeveloper: auth.requireRole('developer'),
        requireViewer: auth.requireRole('viewer'),
      }),
    );
  }
  if (options.servers) {
    void app.register(
      createServerRoutes({ ...options.servers, requireAdmin: auth.requireRole('admin') }),
    );
  }
  if (options.deploy) {
    void app.register(
      createDeployRoutes({
        ...options.deploy,
        requireDeveloper: auth.requireRole('developer'),
        requireViewer: auth.requireRole('viewer'),
      }),
    );
  }
  if (options.apps) {
    void app.register(
      createAppRoutes({
        ...options.apps,
        requireDeveloper: auth.requireRole('developer'),
        requireViewer: auth.requireRole('viewer'),
      }),
    );
  }

  app.get('/healthz', { schema: { response: { 200: healthResponse } } }, () => ({
    status: 'ok' as const,
    service: 'api' as const,
    version: options.version,
    uptimeSeconds: Math.round((performance.now() - started) / 1000),
  }));

  app.get(
    '/readyz',
    { schema: { response: { 200: readinessResponse, 503: readinessResponse } } },
    async (request, reply) => {
      const database = await probe(options.checkDatabase, options.readinessTimeoutMs ?? 2000);
      const ready = database === 'ok';
      if (!ready) request.log.warn({ checks: { database } }, 'not ready');
      const result: ReadinessResponse = {
        status: ready ? 'ready' : 'not_ready',
        checks: { database },
      };
      return reply.code(ready ? 200 : 503).send(result);
    },
  );

  return app;
}

export type App = ReturnType<typeof buildApp>;
