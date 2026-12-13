import type { AppLogsResponse, AppStatusResponse, RollbackResponse } from '@idp/contracts';
import type { Logger } from '@idp/logger';
import type { OperateStore } from './store.ts';

/** Runs the Rollback document on a server (see createRollbackRunner). */
export type RollbackRunner = (server: string, app: string, toSha: string) => Promise<void>;
/** One GET; resolves with the HTTP status or null if nothing answered. */
export type Probe = (url: string) => Promise<number | null>;

/** Reads the last lines of an app's logs from its server. */
export type LogReader = (server: string, app: string, lines: number) => Promise<string>;

export interface OperateServiceOptions {
  readonly logs?: LogReader;
  readonly store: OperateStore;
  readonly rollback: RollbackRunner;
  readonly probe: Probe;
  readonly logger: Logger;
  /** Refuses (returns true) while an apply or a delete is running on the app. */
  readonly busy?: (app: string) => boolean;
  readonly now?: () => Date;
}

export function createOperateService(options: OperateServiceOptions) {
  const { store, logger } = options;
  const now = options.now ?? (() => new Date());
  const rolling = new Set<string>();

  return {
    async rollback(
      app: string,
      env: string,
      toSha: string,
      actorId: string,
      correlationId: string,
    ): Promise<RollbackResponse | 'not_found' | 'server_not_ready' | 'busy'> {
      const key = `${app}/${env}`;
      if (rolling.has(key) || options.busy?.(app)) return 'busy';
      const target = await store.load(app, env);
      if (!target) return 'not_found';
      if (target.server.status !== 'ready') return 'server_not_ready';
      rolling.add(key);
      try {
        await options.rollback(target.server.name, app, toSha);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'rollback failed';
        logger.warn({ app, env, err: message }, 'rollback failed');
        await store.record({
          action: 'app.rollback_failed',
          app,
          environment: env,
          actorId,
          correlationId,
          toSha,
          error: message.slice(0, 300),
        });
        throw error;
      } finally {
        rolling.delete(key);
      }
      await store.record({
        action: 'app.rolled_back',
        app,
        environment: env,
        actorId,
        correlationId,
        toSha,
      });
      return { toSha, finishedAt: now().toISOString() };
    },

    async logs(
      app: string,
      env: string,
      lines: number,
    ): Promise<AppLogsResponse | 'not_found' | 'server_not_ready' | 'unavailable'> {
      if (!options.logs) return 'unavailable';
      const target = await store.load(app, env);
      if (!target) return 'not_found';
      if (target.server.status !== 'ready') return 'server_not_ready';
      const text = await options.logs(target.server.name, app, lines);
      return { text, fetchedAt: now().toISOString() };
    },

    async status(app: string, env: string): Promise<AppStatusResponse | 'not_found'> {
      const target = await store.load(app, env);
      if (!target) return 'not_found';
      const checkedAt = now().toISOString();
      if (!target.url) return { state: 'unknown', url: null, statusCode: null, checkedAt };
      const statusCode = await options.probe(target.url).catch(() => null);
      return {
        state: statusCode === null ? 'down' : statusCode < 500 ? 'up' : 'down',
        url: target.url,
        statusCode,
        checkedAt,
      };
    },
  };
}
export type OperateService = ReturnType<typeof createOperateService>;
