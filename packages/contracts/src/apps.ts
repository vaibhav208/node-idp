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
