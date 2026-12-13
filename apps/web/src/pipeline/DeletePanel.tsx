import type { ApplyRun } from '@idp/contracts';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { ApiError, deleteApp, getDeletion } from '../api/client.ts';

const POLL_MS = 3000;
const MARK: Record<ApplyRun['steps'][number]['status'], string> = {
  pending: '○',
  running: '…',
  done: '✔',
  failed: '✘',
  skipped: '–',
};

/** Admin-only: delete the app everywhere, after a backup that is kept for the retention period. */
export function DeletePanel({
  app,
  retentionDays = 10,
}: {
  readonly app: string;
  readonly retentionDays?: number;
}) {
  const [typed, setTyped] = useState('');
  const [run, setRun] = useState<ApplyRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  // Pick up a deletion that is already going (page reload).
  useEffect(() => {
    const controller = new AbortController();
    getDeletion(app, controller.signal).then(setRun, () => undefined);
    return () => {
      controller.abort();
    };
  }, [app]);

  const running = run?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      getDeletion(app).then(setRun, () => undefined);
    }, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [running, app]);

  async function remove() {
    setStarting(true);
    setError(null);
    try {
      setRun(await deleteApp(app, typed));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to start the deletion.');
    } finally {
      setStarting(false);
    }
  }

  return (
    <section
      aria-label="Delete app"
      className="mt-8 max-w-3xl rounded-lg border border-red-200 bg-white p-4"
    >
      <h2 className="text-base font-semibold text-red-800">Delete app</h2>
      <p className="mt-1 text-sm text-slate-600">
        Backs up the code and configuration, removes the app from its servers, deletes its deploy
        role, route and GitHub repository, then removes it from the platform. The backup is kept for{' '}
        {retentionDays} days and then deleted automatically. Secret values are not part of the
        backup (GitHub never returns them).
      </p>
      {run?.state === 'succeeded' ? null : (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">
              Type <span className="font-mono">{app}</span> to confirm
            </span>
            <input
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
              }}
              disabled={running}
              autoComplete="off"
              spellCheck={false}
              className="rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
            />
          </label>
          <button
            type="button"
            disabled={typed !== app || starting || running}
            onClick={() => void remove()}
            className="rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
          >
            {running ? 'Deleting…' : run?.state === 'failed' ? 'Try again' : 'Delete app'}
          </button>
        </div>
      )}
      {error ? (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      {run ? (
        <>
          <ol className="mt-3 space-y-1 text-sm">
            {run.steps.map((s) => (
              <li key={s.id}>
                <span aria-hidden="true">{MARK[s.status]} </span>
                {s.title}
                <span className="sr-only"> ({s.status})</span>
                {s.detail && s.status === 'failed' ? (
                  <span className="block pl-5 text-red-800">{s.detail}</span>
                ) : null}
              </li>
            ))}
          </ol>
          {run.state === 'succeeded' ? (
            <p role="status" className="mt-3 text-sm text-teal-800">
              Deleted. The backup is kept for {retentionDays} days.{' '}
              <Link to="/apps" className="underline">
                Back to all apps
              </Link>
            </p>
          ) : null}
          {run.state === 'failed' ? (
            <p role="alert" className="mt-3 text-sm text-red-800">
              Deletion failed: {run.error}. Nothing is lost: try again.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
