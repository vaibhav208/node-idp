import { roleAtLeast } from '@idp/contracts';
import type { Role } from '@idp/contracts';
import { useState } from 'react';
import { NavLink, Outlet } from 'react-router';

import { useAuth, useUser } from '../auth/AuthContext.tsx';

const NAV: readonly { to: string; label: string; end: boolean; role: Role }[] = [
  { to: '/', label: 'Dashboard', end: true, role: 'viewer' },
  { to: '/apps', label: 'Apps', end: true, role: 'viewer' },
  { to: '/apps/new', label: 'New app', end: false, role: 'viewer' },
  { to: '/servers', label: 'Servers', end: false, role: 'viewer' },
  { to: '/users', label: 'Users', end: false, role: 'admin' },
];

function Account() {
  const user = useUser();
  const { signOut } = useAuth();
  const [error, setError] = useState(false);
  return (
    <div className="border-t border-slate-200 px-5 py-4 text-sm">
      <p className="truncate font-medium" title={user.name ?? user.githubLogin}>
        {user.githubLogin}
      </p>
      <p className="text-xs text-slate-500">{user.role}</p>
      <button
        type="button"
        onClick={() => {
          setError(false);
          signOut().catch(() => {
            setError(true);
          });
        }}
        className="mt-2 text-xs text-slate-600 underline hover:text-slate-900"
      >
        Sign out
      </button>
      {error ? <p className="mt-1 text-xs text-red-700">Sign-out failed. Try again.</p> : null}
    </div>
  );
}

export function Shell() {
  const user = useUser();
  return (
    <div className="flex min-h-screen">
      <aside className="flex w-56 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex items-center gap-2 px-5 py-4">
          <span className="grid size-8 place-items-center rounded-md bg-teal-700 text-sm font-bold text-white">
            ID
          </span>
          <span className="font-semibold">Node IDP</span>
        </div>
        <nav aria-label="Main" className="flex flex-1 flex-col gap-1 px-3">
          {NAV.filter((item) => roleAtLeast(user.role, item.role)).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `rounded-md px-3 py-2 text-sm ${isActive ? 'bg-teal-50 font-medium text-teal-800' : 'text-slate-600 hover:bg-slate-100'}`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <Account />
      </aside>
      <main className="flex-1 px-8 py-6">
        <Outlet />
      </main>
    </div>
  );
}
