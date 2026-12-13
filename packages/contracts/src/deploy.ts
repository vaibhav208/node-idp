import { z } from 'zod';
import { appName } from './apps.ts';

export const environmentName = z.string().regex(/^[a-z][a-z0-9-]{1,19}$/);
export const serverName = z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/);

export const environmentParams = z.object({ name: appName, env: environmentName });

/** One chosen pipeline module and its settings. Values are checked against the module's own schema by the engine. */
export const pipelineItem = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,29}$/),
  params: z
    .record(z.string().max(30), z.union([z.string().max(60), z.number(), z.boolean()]))
    .optional(),
});

/** `PUT /apps/:name/environments/:env`: the whole deploy configuration; every save is a new numbered revision. */
export const saveEnvironmentRequest = z.object({
  server: serverName,
  port: z.number().int().min(1024).max(65535),
  memoryMb: z.number().int().min(64).max(8192).default(256),
  pipeline: z.array(pipelineItem).min(1).max(20),
});

export const environmentSpec = z.object({
  server: serverName,
  port: z.number().int(),
  memoryMb: z.number().int(),
  deployPath: z.string(),
  /** The release of the modules the workflow calls (fixed at save time). */
  modulesRef: z.string(),
  pipeline: z.array(
    z.object({
      id: z.string(),
      params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    }),
  ),
});
export type EnvironmentSpec = z.infer<typeof environmentSpec>;

export const environmentResponse = z.object({
  environment: environmentName,
  revision: z.number().int().positive(),
  spec: environmentSpec,
  /** The GitHub Actions workflow this configuration produces (what Apply would push). */
  workflow: z.string(),
});
export type EnvironmentResponse = z.infer<typeof environmentResponse>;

/** What the builder shows for one module (from `module.yaml`). */
export const moduleInfo = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  stage: z.enum(['setup', 'install', 'quality', 'build', 'package']),
  requires: z.array(z.string()),
  repeatable: z.boolean(),
  params: z.record(
    z.string(),
    z.object({
      type: z.enum(['string', 'number', 'boolean']),
      description: z.string(),
      default: z.union([z.string(), z.number(), z.boolean()]),
      options: z.array(z.string()).optional(),
      min: z.number().optional(),
      max: z.number().optional(),
    }),
  ),
});
export const moduleListResponse = z.object({ modules: z.array(moduleInfo) });
export type ModuleInfo = z.infer<typeof moduleInfo>;

/** Result of checking a configuration without saving it. */
export const previewResponse = z.object({
  valid: z.boolean(),
  /** Readable problems (module and parameter names, never values). */
  problems: z.array(z.string()),
  /** Present when valid: the settings as they would be stored, and the workflow they produce. */
  spec: environmentSpec.optional(),
  workflow: z.string().optional(),
});
export type PreviewResponse = z.infer<typeof previewResponse>;

export const serverSummary = z.object({
  name: serverName,
  placement: z.enum(['private_alb', 'public_ip']),
  instanceType: z.string(),
  status: z.enum(['pending', 'provisioning', 'ready', 'failed', 'deleting', 'deleted']),
  /** Environments of apps already on this server. */
  environments: z.number().int().nonnegative(),
});
export const serverListResponse = z.object({ servers: z.array(serverSummary) });
export type ServerSummary = z.infer<typeof serverSummary>;

/** Instance types the platform offers (Free Plan accounts only allow some). */
export const INSTANCE_TYPES = ['t3.micro', 't3.small', 't4g.micro', 't4g.small'] as const;

/** `POST /servers`: create a server (Terraform runs in the background; poll `GET /servers`). */
export const createServerRequest = z.object({
  name: serverName.min(3).max(40),
  placement: z.enum(['private_alb', 'public_ip']).default('private_alb'),
  instanceType: z.enum(INSTANCE_TYPES).default('t3.micro'),
});
export const serverNameParams = z.object({ name: serverName });

export const applyStep = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['pending', 'running', 'done', 'failed', 'skipped']),
  detail: z.string().optional(),
});
/** Progress of one Apply (kept in the API's memory; a restart forgets finished runs). */
export const applyRunResponse = z.object({
  state: z.enum(['running', 'succeeded', 'failed']),
  startedAt: z.iso.datetime(),
  steps: z.array(applyStep),
  /** Where the pipeline run can be watched. */
  actionsUrl: z.url().optional(),
  error: z.string().optional(),
});
export type ApplyRun = z.infer<typeof applyRunResponse>;
