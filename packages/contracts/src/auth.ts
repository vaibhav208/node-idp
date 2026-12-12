import { z } from 'zod';

/** Platform roles, lowest to highest. Each role can do everything the ones before it can. */
export const ROLES = ['viewer', 'developer', 'admin'] as const;
export const role = z.enum(ROLES);
export type Role = z.infer<typeof role>;

/** True when `actual` is at least `required` (viewer < developer < admin). */
export function roleAtLeast(actual: Role, required: Role): boolean {
  return ROLES.indexOf(actual) >= ROLES.indexOf(required);
}

/** A platform user as the API returns it. */
export const user = z.object({
  id: z.uuid(),
  githubLogin: z.string(),
  name: z.string().nullable(),
  role,
});
export type User = z.infer<typeof user>;

/** GET /auth/me: the signed-in user (401 when not signed in). */
export const meResponse = z.object({ user });
export type MeResponse = z.infer<typeof meResponse>;

/** GET /users (admin). */
export const userListResponse = z.object({
  users: z.array(user.extend({ createdAt: z.iso.datetime() })),
});
export type UserListResponse = z.infer<typeof userListResponse>;

/** PATCH /users/:id (admin): change another user's role. */
export const updateUserRequest = z.object({ role }).strict();
export type UpdateUserRequest = z.infer<typeof updateUserRequest>;
export const userIdParams = z.object({ id: z.uuid() });

/**
 * Why a login failed. The API redirects to `/login?error=<code>`; the web app
 * shows a fixed message per code (never text taken from the URL).
 */
export const LOGIN_ERRORS = [
  'not_member', // signed in to GitHub, but not a member of the platform's org
  'org_restricted', // the org hasn't approved this OAuth app (third-party access policy)
  'denied', // the user cancelled on GitHub
  'expired', // state missing or mismatched: login took too long or was replayed
  'failed', // GitHub or the platform failed
] as const;
export const loginError = z.enum(LOGIN_ERRORS);
export type LoginError = z.infer<typeof loginError>;
