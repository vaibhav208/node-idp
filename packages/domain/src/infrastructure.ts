/** The per-server / per-app Terraform stacks the platform can run (D28). */
export const STACKS = ['ec2-node-host', 'app-route', 'app-deploy-access'] as const;
export type Stack = (typeof STACKS)[number];

export interface StackRequest {
  readonly stack: Stack;
  /** State and resource name: the server, the app, or `<app>-<env>`. */
  readonly instance: string;
  /** Inputs for the stack; checked against that stack's schema before anything runs. */
  readonly vars: Readonly<Record<string, string | number | boolean>>;
}

/** Terraform outputs of a stack (string values only; sensitive ones are never read). */
export type StackOutputs = Readonly<Record<string, string>>;

/**
 * Port: create and destroy infrastructure. The adapter owns credentials and
 * state; callers pass names and inputs only.
 */
export interface InfrastructureRunner {
  apply(request: StackRequest): Promise<StackOutputs>;
  /**
   * `vars` are optional: pass them when the stack's inputs may no longer be on disk
   * (a destroy needs the same required inputs as the apply that created it).
   */
  destroy(
    request: Pick<StackRequest, 'stack' | 'instance'> & Partial<Pick<StackRequest, 'vars'>>,
  ): Promise<void>;
}

export type InfrastructureErrorReason =
  | 'invalid_input' // rejected before running
  | 'failed' // terraform exited with an error
  | 'timeout';

/** Messages carry the reason and a short tail of Terraform's own error text, never inputs or credentials. */
export class InfrastructureError extends Error {
  readonly reason: InfrastructureErrorReason;
  constructor(reason: InfrastructureErrorReason, message: string) {
    super(message);
    this.name = 'InfrastructureError';
    this.reason = reason;
  }
}
