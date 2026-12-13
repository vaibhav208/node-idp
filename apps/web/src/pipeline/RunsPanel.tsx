import type { PipelineRunsResponse } from '@idp/contracts';
import { useEffect, useState } from 'react';

import { ApiError, getPipelineRuns } from '../api/client.ts';

type Run = PipelineRunsResponse['runs'][number];

/** One word and a colour for a run: GitHub's status and conclusion folded together. */
export function runLabel(run: Run): { text: string; tone: string } {
  if (run.status !== 'completed')
    return {
      text: run.status === 'queued' ? 'queued' : 'running',
      tone: 'bg-amber-100 text-amber-900',
    };
  if (run.conclusion === 'success')
    return { text: 'succeeded', tone: 'bg-green-100 text-green-900' };
  return { text: run.conclusion ?? 'finished', tone: 'bg-red-100 text-red-800' };
}

/** The latest pipeline runs (refreshes every few seconds while one is still going). */
export function RunsPanel({
  app,
  pollMs = 8000,
}: {
  readonly app: string;
  readonly pollMs?: number;
}) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      getPipelineRuns(app, controller.signal).then(
        (r) => {
          setError(null);
          setRuns(r.runs);
          if (r.runs.some((x) => x.status !== 'completed')) timer = setTimeout(load, pollMs);
        },
        (e: unknown) => {
          if (!controller.signal.aborted)
            setError(e instanceof ApiError ? e.message : 'Failed to load pipeline runs.');
        },
      );
    };
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [app, pollMs]);

  return (
    <section
      aria-label="Pipeline runs"
      className="mt-8 max-w-3xl rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 className="text-base font-semibold">Pipeline runs</h2>
      {error ? (
        <p role="alert" className="mt-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      {runs === null ? (
        error ? null : (
          <p className="mt-2 text-sm text-slate-500">Loading…</p>
        )
      ) : runs.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">No runs yet. Apply starts the first one.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-100 text-sm">
          {runs.map((run) => {
            const label = runLabel(run);
            return (
              <li key={run.id} className="flex items-center gap-3 py-2">
                <span className={`rounded px-2 py-0.5 text-xs font-medium ${label.tone}`}>
                  {label.text}
                </span>
                <code className="text-slate-700">{run.sha.slice(0, 7)}</code>
                <span className="text-slate-500">{new Date(run.createdAt).toLocaleString()}</span>
                <a
                  href={run.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="ml-auto text-teal-700 underline"
                >
                  Open on GitHub
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
