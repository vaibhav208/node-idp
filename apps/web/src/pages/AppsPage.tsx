import type { AppSummary } from '@idp/contracts';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { ApiError, listApps } from '../api/client.ts';
import { PageHeader } from './PageHeader.tsx';

export function AppsPage() {
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    listApps(controller.signal).then(setApps, (e: unknown) => {
      if (!controller.signal.aborted)
        setError(e instanceof ApiError ? e.message : 'Failed to load apps.');
    });
    return () => {
      controller.abort();
    };
  }, []);

  return (
    <>
      <PageHeader title="Apps">
        Every app the platform manages, with its repo and environments.
      </PageHeader>
      {error ? (
        <p role="alert" className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      {apps === null ? (
        error ? null : (
          <p className="text-sm text-slate-500">Loading…</p>
        )
      ) : apps.length === 0 ? (
        <div className="max-w-3xl rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center">
          <p className="text-slate-600">No apps yet.</p>
          <Link
            to="/apps/new"
            className="mt-4 inline-block rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
          >
            New app
          </Link>
        </div>
      ) : (
        <table className="w-full max-w-5xl border-collapse overflow-hidden rounded-lg border border-slate-200 bg-white text-left text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="px-4 py-2 font-medium">App</th>
              <th className="px-4 py-2 font-medium">Repository</th>
              <th className="px-4 py-2 font-medium">URL</th>
              <th className="px-4 py-2 font-medium">Environments</th>
              <th className="px-4 py-2 font-medium">Created</th>
            </tr>
          </thead>
          <tbody>
            {apps.map((app) => (
              <tr key={app.name} className="border-t border-slate-200">
                <td className="px-4 py-2 font-medium">
                  <Link to={`/apps/${app.name}`} className="text-teal-700 underline">
                    {app.name}
                  </Link>
                </td>
                <td className="px-4 py-2">
                  <a
                    href={app.repositoryUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-teal-700 underline"
                  >
                    Open on GitHub
                  </a>
                </td>
                <td className="px-4 py-2">
                  {app.url ? (
                    <a
                      href={app.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="break-all text-teal-700 underline"
                    >
                      {app.url}
                    </a>
                  ) : (
                    <span className="text-slate-500">not deployed yet</span>
                  )}
                </td>
                <td className="px-4 py-2">
                  {app.environments.length > 0 ? app.environments.join(', ') : 'none yet'}
                </td>
                <td className="px-4 py-2 text-slate-600">
                  {new Date(app.createdAt).toLocaleDateString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
