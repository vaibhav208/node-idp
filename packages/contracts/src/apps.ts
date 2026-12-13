import { z } from 'zod';

/** 3-40 chars, a-z 0-9 -, starts with a letter (same rule as the database CHECK). */
export const appName = z.string().regex(/^[a-z][a-z0-9-]{2,39}$/);

/** `POST /apps?name=...` with the ZIP as the request body. */
export const createAppQuery = z.object({ name: appName });

export const createAppResponse = z.object({
  id: z.uuid(),
  name: appName,
  repositoryUrl: z.url(),
  fileCount: z.number().int().nonnegative(),
  /** Entries left out on purpose (OS junk, .git, uploaded workflows). */
  skipped: z.array(z.string()),
});
export type CreateAppResponse = z.infer<typeof createAppResponse>;

export const appSummary = z.object({
  name: appName,
  repositoryUrl: z.url(),
  createdAt: z.iso.datetime(),
  environments: z.array(z.string()),
});
export const appListResponse = z.object({ apps: z.array(appSummary) });
export type AppSummary = z.infer<typeof appSummary>;

/**
 * Names of the variables and secrets a user adds to an app's repo. Upper case like
 * environment variables; GITHUB_* and IDP_* are reserved (GitHub's and the platform's own).
 */
export const configName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/)
  .refine((n) => !n.startsWith('GITHUB_') && !n.startsWith('IDP_'), {
    error: 'GITHUB_ and IDP_ are reserved prefixes',
  });
export const configKind = z.enum(['variable', 'secret']);

/** What GitHub holds for the app: variables with values, secrets by name only. */
export const appConfigResponse = z.object({
  variables: z.array(z.object({ name: configName, value: z.string() })),
  secrets: z.array(configName),
});
export type AppConfigResponse = z.infer<typeof appConfigResponse>;

/** Add or update; both parts are optional. Secret values are written to GitHub and never stored here. */
export const putAppConfigRequest = z.object({
  variables: z.record(configName, z.string().max(4096)).default({}),
  secrets: z
    .record(
      configName,
      z
        .string()
        .min(1)
        .max(48 * 1024),
    )
    .default({}),
});
export type PutAppConfigRequest = z.input<typeof putAppConfigRequest>;

export const appConfigParams = z.object({ name: appName });
export const appConfigItemParams = z.object({
  name: appName,
  kind: configKind,
  key: configName,
});
