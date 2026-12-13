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
