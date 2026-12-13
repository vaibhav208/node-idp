import type { InfrastructureRunner } from '@idp/domain';
import type { Logger } from '@idp/logger';
import type { ServerStore } from './store.ts';

export interface ServerServiceOptions {
  readonly store: ServerStore;
  readonly runner: InfrastructureRunner;
  readonly logger: Logger;
  /** Availability zone index for new servers (NAT lives in one AZ; keep servers near it). Default 0. */
  readonly azIndex?: number;
  readonly nodeMajor?: 22 | 24;
  /** Installs the software on a new server (SSM). Without it a server is ready as soon as Terraform is. */
  readonly bootstrap?: (server: string) => Promise<void>;
}

/**
 * Runs Terraform for servers in the background and records the result. The API
 * answers 202 at once; callers poll the inventory. Work in flight when the API
 * stops is marked failed on the next start (see `failInterrupted`).
 */
export function createServerService(options: ServerServiceOptions) {
  const { store, runner, logger } = options;
  const running = new Set<Promise<void>>();

  function track(job: Promise<void>): void {
    running.add(job);
    void job.finally(() => running.delete(job));
  }

  return {
    /** Start creating; the row already exists in `provisioning`. */
    provision(name: string, placement: 'private_alb' | 'public_ip', instanceType: string): void {
      track(
        (async () => {
          try {
            const outputs = await runner.apply({
              stack: 'ec2-node-host',
              instance: name,
              vars: {
                placement,
                instance_type: instanceType,
                az_index: options.azIndex ?? 0,
                node_major: options.nodeMajor ?? 24,
                root_volume_gb: 16,
              },
            });
            await options.bootstrap?.(name);
            await store.markReady(name, {
              ...(outputs.instance_id ? { instanceId: outputs.instance_id } : {}),
              ...(outputs.private_ip ? { privateIp: outputs.private_ip } : {}),
            });
            logger.info({ server: name }, 'server ready');
          } catch (error) {
            logger.error({ server: name, err: error }, 'server provisioning failed');
            await store.markFailed(name, error instanceof Error ? error.message : 'unknown error');
          }
        })().catch((error: unknown) => {
          logger.error({ server: name, err: error }, 'could not record server provisioning result');
        }),
      );
    },

    /** Start destroying; the row is already in `deleting`. */
    destroy(name: string): void {
      track(
        (async () => {
          try {
            await runner.destroy({ stack: 'ec2-node-host', instance: name });
            await store.markDeleted(name);
            logger.info({ server: name }, 'server deleted');
          } catch (error) {
            logger.error({ server: name, err: error }, 'server destroy failed');
            await store.markFailed(name, error instanceof Error ? error.message : 'unknown error');
          }
        })().catch((error: unknown) => {
          logger.error({ server: name, err: error }, 'could not record server destroy result');
        }),
      );
    },

    /** Resolves when all background work has finished (tests, graceful shutdown). */
    async idle(): Promise<void> {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
  };
}
export type ServerService = ReturnType<typeof createServerService>;
