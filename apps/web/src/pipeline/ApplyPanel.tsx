import type { ApplyRun } from '@idp/contracts';
import { useEffect, useState } from 'react';

import { ApiError, getApply, startApply } from '../api/client.ts';

const POLL_MS = 3000;
const MARK: Record<ApplyRun['steps'][number]['status'], string> = {
  pending: '○',
  running: '…',
  done: '✔',
  failed: '✘',
  skipped: '–',
};

/** Admin-only: creates the deploy role and route, sets variables, pushes the workflow. */
export function ApplyPanel({ app, env }: { readonly app: string; readonly env: string }) {
  const [run, setRun] = useState<ApplyRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  // Pick up a run that is already going (page reload).
  useEffect(() => {
    const controller = new AbortController();
    getApply(app, env, controller.signal).then(setRun, () => undefined);
    return () => {
      controller.abort();
    };
  }, [app, env]);

  const running = run?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      getApply(app, env).then(setRun, () => undefined);
    }, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [running, app, env]);

  async function apply() {
    setStarting(true);
    setError(null);
    try {
      setRun(await startApply(app, env));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to start the apply.');
    } finally {
      setStarting(false);
    }
  }

  return (
    <section
      aria-label="Apply"
      className="mt-8 max-w-3xl rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 className="text-base font-semibold">Apply</h2>
      <p className="mt-1 text-sm text-slate-600">
        Creates the deploy role and route, sets the repository variables and pushes the workflow,
        which starts the first pipeline run. Applies the latest saved revision.
      </p>
      <button
        type="button"
        disabled={starting || running}
        onClick={() => void apply()}
        className="mt-3 rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50"
      >
        {running ? 'Applying…' : 'Apply'}
      </button>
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
          {run.state === 'succeeded' && run.actionsUrl ? (
            <p role="status" className="mt-3 text-sm text-teal-800">
              Done.{' '}
              <a href={run.actionsUrl} className="underline" target="_blank" rel="noreferrer">
                Watch the pipeline run on GitHub
              </a>
            </p>
          ) : null}
          {run.state === 'failed' ? (
            <p role="alert" className="mt-3 text-sm text-red-800">
              Apply failed: {run.error}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
