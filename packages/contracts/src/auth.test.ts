import { describe, expect, it } from 'vitest';
import { loginError, meResponse, roleAtLeast, ROLES, updateUserRequest } from './index.ts';

describe('roles', () => {
  it('orders viewer < developer < admin', () => {
    expect(ROLES).toEqual(['viewer', 'developer', 'admin']);
    expect(roleAtLeast('admin', 'developer')).toBe(true);
    expect(roleAtLeast('developer', 'developer')).toBe(true);
    expect(roleAtLeast('developer', 'admin')).toBe(false);
    expect(roleAtLeast('viewer', 'developer')).toBe(false);
  });
});

describe('auth contracts', () => {
  const user = {
    id: '01937a4e-1234-7000-8000-000000000001',
    githubLogin: 'octocat',
    name: null,
    role: 'viewer',
  };

  it('accepts a signed-in user and rejects unknown roles', () => {
    expect(meResponse.parse({ user })).toEqual({ user });
    expect(meResponse.safeParse({ user: { ...user, role: 'root' } }).success).toBe(false);
  });

  it('accepts only a role in a role change (no other fields)', () => {
    expect(updateUserRequest.safeParse({ role: 'admin' }).success).toBe(true);
    expect(updateUserRequest.safeParse({ role: 'admin', githubLogin: 'x' }).success).toBe(false);
    expect(updateUserRequest.safeParse({}).success).toBe(false);
  });

  it('knows a fixed set of login errors', () => {
    expect(loginError.safeParse('not_member').success).toBe(true);
    expect(loginError.safeParse('<script>').success).toBe(false);
  });
});
