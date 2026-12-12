import { NavLink, Outlet } from 'react-router';

const NAV = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/apps', label: 'Apps', end: true },
  { to: '/apps/new', label: 'New app', end: false },
  { to: '/servers', label: 'Servers', end: false },
] as const;

export function Shell() {
  return (
    <div className="flex min-h-screen">
      <aside className="w-56 shrink-0 border-r border-slate-200 bg-white">
        <div className="flex items-center gap-2 px-5 py-4">
          <span className="grid size-8 place-items-center rounded-md bg-teal-700 text-sm font-bold text-white">
            ID
          </span>
          <span className="font-semibold">Node IDP</span>
        </div>
        <nav aria-label="Main" className="flex flex-col gap-1 px-3">
          {NAV.map((item) => (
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
      </aside>
      <main className="flex-1 px-8 py-6">
        <Outlet />
      </main>
    </div>
  );
}
