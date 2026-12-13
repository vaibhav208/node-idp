import { z } from 'zod';
import type { Stack } from '@idp/domain';

const name = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;

/** Inputs each stack accepts. Strict: unknown keys are refused, so a typo can't silently do nothing. */
export const STACK_INPUTS: Record<Stack, z.ZodType> = {
  'ec2-node-host': z.strictObject({
    placement: z.enum(['private_alb', 'public_ip']),
    instance_type: z.string().regex(/^[a-z][a-z0-9]{1,9}\.[a-z0-9]{3,12}$/),
    az_index: z.number().int().min(0).max(2),
    node_major: z.union([z.literal(22), z.literal(24)]),
    root_volume_gb: z.number().int().min(8).max(200),
  }),
  'app-route': z.strictObject({
    server: z.string().regex(name),
    priority: z.number().int().min(1).max(50_000),
    health_check_path: z.string().regex(/^\/[A-Za-z0-9._~/-]{0,100}$/).optional(),
  }),
  'app-deploy-access': z.strictObject({
    app: z.string().regex(/^[a-z][a-z0-9-]{2,39}$/),
    environment: z.string().regex(/^[a-z][a-z0-9-]{1,19}$/),
    server: z.string().regex(name),
    github_repo: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
    github_repo_id: z.number().int().positive(),
    github_org_id: z.number().int().positive(),
  }),
};

export const INSTANCE_NAME = name;
