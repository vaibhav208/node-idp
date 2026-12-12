import { z } from 'zod';

/** Build stages in the order they run. The engine sorts chosen modules by stage. */
export const STAGES = ['setup', 'install', 'quality', 'build', 'package'] as const;
export type Stage = (typeof STAGES)[number];

const paramValue = z.union([z.string(), z.number(), z.boolean()]);
export type ParamValue = z.infer<typeof paramValue>;

/** One setting the user can change in the UI. Values reach the action only through `with:` inputs. */
export const moduleParam = z.strictObject({
  type: z.enum(['string', 'number', 'boolean']),
  description: z.string().min(1).max(200),
  default: paramValue,
  /** String params only: the allowed values (a dropdown). */
  options: z.array(z.string().min(1).max(60)).min(1).max(20).optional(),
  /** String params without options must match this (kept short and safe: no shell characters). */
  pattern: z.string().max(120).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
});
export type ModuleParam = z.infer<typeof moduleParam>;

/** The contents of pipeline-modules/<id>/module.yaml. */
export const moduleManifest = z
  .strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,29}$/),
    name: z.string().min(1).max(60),
    description: z.string().min(1).max(300),
    stage: z.enum(STAGES),
    /** Modules that must also be in the pipeline (they run earlier because of their stage). */
    requires: z
      .array(z.string().regex(/^[a-z][a-z0-9-]{1,29}$/))
      .max(10)
      .default([]),
    /** Can the same module be added twice? Default no. */
    repeatable: z.boolean().default(false),
    params: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,29}$/), moduleParam).default({}),
  })
  .superRefine((manifest, ctx) => {
    for (const [name, param] of Object.entries(manifest.params)) {
      const fail = (message: string) => {
        ctx.addIssue({ code: 'custom', path: ['params', name], message });
      };
      if (typeof param.default !== param.type) fail('default must match type');
      if (param.type !== 'string' && (param.options ?? param.pattern)) {
        fail('options and pattern are for string params only');
      }
      if (param.type !== 'number' && (param.min !== undefined || param.max !== undefined)) {
        fail('min and max are for number params only');
      }
      if (
        param.options &&
        typeof param.default === 'string' &&
        !param.options.includes(param.default)
      ) {
        fail('default must be one of options');
      }
      if (param.type === 'string' && !param.options && !param.pattern) {
        fail('string params need options or a pattern');
      }
    }
    if (manifest.requires.includes(manifest.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['requires'],
        message: 'a module cannot require itself',
      });
    }
  });
export type ModuleManifest = z.infer<typeof moduleManifest>;
