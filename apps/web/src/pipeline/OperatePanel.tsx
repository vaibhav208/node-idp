import { useCallback, useEffect, useState } from 'react';

import { ApiError, getAppLogs, getAppStatus, rollbackApp } from '../api/client.ts';
import type { AppStatusResponse } from '@idp/contracts';

const TONE = {
  up: 'bg-green-100 text-green-900',
  down: 'bg-red-100 text-red-800',
  unknown: 'bg-slate-100 text-slate-700',
} as const;

/** Is the app answering, and (admins) switch it back to the previous release. */
export function OperatePanel({
  app,
  env,
  isAdmin,
  canViewLogs = false,
}: {
  readonly app: string;
  readonly env: string;
  readonly isAdmin: boolean;
  readonly canViewLogs?: boolean;
}) {
  const [status, setStatus] = useState<AppStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [logs, setLogs] = useState<string | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const check = useCallback(
    (signal?: AbortSignal) => {
      getAppStatus(app, env, signal).then(
        (s) => {
          setError(null);
          setStatus(s);
        },
        (e: unknown) => {
          if (!signal?.aborted)
            setError(e instanceof ApiError ? e.message : 'Could not check the app.');
        },
      );
    },
    [app, env],
  );

  useEffect(() => {
    const controller = new AbortController();
    check(controller.signal);
    return () => {
      controller.abort();
    };
  }, [check]);

  async function showLogs() {
    setLoadingLogs(true);
    setError(null);
    try {
      setLogs((await getAppLogs(app, env, 100)).text);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not read the logs.');
    } finally {
      setLoadingLogs(false);
    }
  }

  async function rollBack() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await rollbackApp(app, env);
      setMessage('Rolled back to the previous release.');
      setConfirming(false);
      check();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Rollback failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Status"
      className="mt-8 max-w-3xl rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 className="text-base font-semibold">Status of {env}</h2>
      {error ? (
        <p role="alert" className="mt-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="mt-2 text-sm text-teal-800">
          {message}
        </p>
      ) : null}
      {status === null ? (
        error ? null : (
          <p className="mt-2 text-sm text-slate-500">Checking…</p>
        )
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${TONE[status.state]}`}>
            {status.state}
          </span>
          {status.url ? (
            <a
              href={status.url}
              target="_blank"
              rel="noreferrer noopener"
              className="break-all text-teal-700 underline"
            >
              {status.url}
            </a>
          ) : (
            <span className="text-slate-500">no URL yet (apply first)</span>
          )}
          {status.statusCode !== null ? (
            <span className="text-slate-500">HTTP {status.statusCode}</span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              check();
            }}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50"
          >
            Check again
          </button>
        </div>
      )}
      {canViewLogs ? (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <button
            type="button"
            disabled={loadingLogs}
            onClick={() => void showLogs()}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50"
          >
            {loadingLogs ? 'Reading…' : logs === null ? 'Show logs' : 'Refresh logs'}
          </button>
          {logs !== null ? (
            <pre
              aria-label="App logs"
              className="mt-3 max-h-96 overflow-auto rounded-md bg-slate-900 p-3 text-xs text-slate-100"
            >
              {logs === '' ? '(no output)' : logs}
            </pre>
          ) : null}
        </div>
      ) : null}
      {isAdmin ? (
        <div className="mt-4 border-t border-slate-100 pt-3">
          {confirming ? (
            <div className="flex items-center gap-3 text-sm">
              <span className="text-slate-700">
                Switch {env} back to the release before the current one?
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void rollBack()}
                className="rounded-md bg-red-700 px-3 py-1.5 text-white hover:bg-red-800 disabled:opacity-50"
              >
                {busy ? 'Rolling back…' : 'Yes, roll back'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                }}
                className="rounded-md border border-slate-300 px-3 py-1.5"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setConfirming(true);
              }}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50"
            >
              Roll back to the previous release
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
