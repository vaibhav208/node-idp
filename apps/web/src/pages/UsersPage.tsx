import { ROLES } from '@idp/contracts';
import type { Role, UserListResponse } from '@idp/contracts';
import { useEffect, useState } from 'react';

import { ApiError, listUsers, updateUserRole } from '../api/client.ts';
import { useUser } from '../auth/AuthContext.tsx';
import { PageHeader } from './PageHeader.tsx';

type Listed = UserListResponse['users'][number];

/** Admins see every user and change roles (not their own). */
export function UsersPage() {
  const me = useUser();
  const [users, setUsers] = useState<Listed[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    listUsers(controller.signal).then(setUsers, (e: unknown) => {
      if (!controller.signal.aborted)
        setError(e instanceof ApiError ? e.message : 'Failed to load users.');
    });
    return () => {
      controller.abort();
    };
  }, []);

  async function changeRole(user: Listed, role: Role) {
    setSaving(user.id);
    setError(null);
    try {
      const updated = await updateUserRole(user.id, role);
      setUsers(
        (list) =>
          list?.map((u) => (u.id === updated.id ? { ...u, role: updated.role } : u)) ?? null,
      );
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to change the role.');
    } finally {
      setSaving(null);
    }
  }

  return (
    <>
      <PageHeader title="Users">
        Everyone who has signed in. Viewers can look, developers can create apps, admins can apply
        changes and manage roles.
      </PageHeader>
      {error ? (
        <p role="alert" className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      {users === null ? (
        error ? null : (
          <p className="text-sm text-slate-500">Loading…</p>
        )
      ) : (
        <table className="w-full max-w-3xl rounded-lg border border-slate-200 bg-white text-sm">
          <thead className="border-b border-slate-200 text-left text-slate-500">
            <tr>
              <th className="px-4 py-2 font-medium">GitHub login</th>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-4 py-2 font-medium">Role</th>
              <th className="px-4 py-2 font-medium">First sign-in</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className="border-b border-slate-100 last:border-0">
                <td className="px-4 py-2 font-medium">{user.githubLogin}</td>
                <td className="px-4 py-2 text-slate-600">{user.name ?? '–'}</td>
                <td className="px-4 py-2">
                  {user.id === me.id ? (
                    <span title="You can't change your own role">{user.role} (you)</span>
                  ) : (
                    <select
                      aria-label={`Role of ${user.githubLogin}`}
                      value={user.role}
                      disabled={saving === user.id}
                      onChange={(event) => {
                        void changeRole(user, event.target.value as Role);
                      }}
                      className="rounded-md border border-slate-300 bg-white px-2 py-1"
                    >
                      {ROLES.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
                <td className="px-4 py-2 text-slate-600">
                  {new Date(user.createdAt).toLocaleDateString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
