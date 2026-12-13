import type { ServerSummary } from '@idp/contracts';

export interface NewServer {
  readonly name: string;
  readonly placement: 'private_alb' | 'public_ip';
  readonly instanceType: string;
  readonly actorId: string;
  readonly correlationId: string;
}

/** Persistence for the server inventory and its lifecycle (status changes are audited). */
export interface ServerStore {
  /** Insert in status `provisioning` under the platform's AWS account; 'exists' if the name is taken. */
  create(server: NewServer): Promise<ServerSummary | 'exists'>;
  find(name: string): Promise<{ summary: ServerSummary; environments: number } | null>;
  markReady(name: string, facts: { instanceId?: string; privateIp?: string }): Promise<void>;
  markFailed(name: string, reason: string): Promise<void>;
  /** `provisioning` -> `deleting`; false if the server isn't `ready` or `failed`. */
  beginDelete(name: string, actorId: string, correlationId: string): Promise<boolean>;
  markDeleted(name: string): Promise<void>;
  /** At startup: work that was running when the API stopped can't be resumed. Returns how many. */
  failInterrupted(): Promise<number>;
}
