import { Link } from 'react-router';

import { PageHeader } from './PageHeader.tsx';

export function AppsPage() {
  return (
    <>
      <PageHeader title="Apps">
        Every app the platform manages, with its repo, environments and server.
      </PageHeader>
      <div className="max-w-3xl rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center">
        <p className="text-slate-600">No apps yet. The list arrives with the apps API (Phase 2).</p>
        <Link
          to="/apps/new"
          className="mt-4 inline-block rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
        >
          New app
        </Link>
      </div>
    </>
  );
}
