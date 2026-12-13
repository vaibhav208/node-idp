import { environmentName, roleAtLeast, serverName } from '@idp/contracts';
import type { ModuleInfo, PreviewResponse, ServerSummary } from '@idp/contracts';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';

import {
  ApiError,
  getEnvironment,
  listModules,
  listServers,
  previewEnvironment,
  saveEnvironment,
} from '../api/client.ts';
import type { EnvironmentInput } from '../api/client.ts';
import { useUser } from '../auth/AuthContext.tsx';
import { DeletePanel } from '../pipeline/DeletePanel.tsx';
import { ConfigPanel } from '../pipeline/ConfigPanel.tsx';
import { OperatePanel } from '../pipeline/OperatePanel.tsx';
import { RunsPanel } from '../pipeline/RunsPanel.tsx';
import { RuntimePanel } from '../pipeline/RuntimePanel.tsx';
import { ApplyPanel } from '../pipeline/ApplyPanel.tsx';
import { Builder, newEntry } from '../pipeline/Builder.tsx';
import type { PipelineEntry } from '../pipeline/Builder.tsx';
import { PageHeader } from './PageHeader.tsx';

const DEFAULT_PIPELINE = ['setup-node', 'install-deps', 'test', 'upload-artifact'];
const PREVIEW_DELAY_MS = 400;

const field = 'w-full rounded-md border border-slate-300 px-3 py-2 text-sm';

/** Deploy settings of one app environment: pick modules, see the workflow, save a revision. */
export function AppPage() {
  const { name = '' } = useParams();
  const user = useUser();
  const canSave = roleAtLeast(user.role, 'developer');

  const [modules, setModules] = useState<ModuleInfo[] | null>(null);
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [env, setEnv] = useState('dev');
  const [server, setServer] = useState('');
  const [port, setPort] = useState(3001);
  const [memoryMb, setMemoryMb] = useState(256);
  const [entries, setEntries] = useState<PipelineEntry[]>([]);
  const [revision, setRevision] = useState<number | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    listModules(controller.signal).then(setModules, (e: unknown) => {
      if (!controller.signal.aborted)
        setError(e instanceof ApiError ? e.message : 'Failed to load the modules.');
    });
    return () => {
      controller.abort();
    };
  }, []);

  // Known servers are only suggestions: a failure here must not block the page.
  useEffect(() => {
    const controller = new AbortController();
    listServers(controller.signal).then(setServers, () => undefined);
    return () => {
      controller.abort();
    };
  }, []);

  // Load what is saved for this environment (or start from the default pipeline).
  const envValid = environmentName.safeParse(env).success;
  useEffect(() => {
    if (!envValid || modules === null) return;
    const controller = new AbortController();
    getEnvironment(name, env, controller.signal).then(
      (existing) => {
        setSaved(null);
        if (existing) {
          setRevision(existing.revision);
          setServer(existing.spec.server);
          setPort(existing.spec.port);
          setMemoryMb(existing.spec.memoryMb);
          setEntries(existing.spec.pipeline.map((s) => newEntry(s.id, s.params)));
        } else {
          setRevision(null);
          setEntries(DEFAULT_PIPELINE.map((id) => newEntry(id)));
        }
      },
      (e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof ApiError ? e.message : 'Failed to load the environment.');
      },
    );
    return () => {
      controller.abort();
    };
  }, [name, env, envValid, modules]);

  const input: EnvironmentInput = useMemo(
    () => ({
      server,
      port,
      memoryMb,
      pipeline: entries.map((e) => ({ id: e.id, params: { ...e.params } })),
    }),
    [server, port, memoryMb, entries],
  );
  const serverValid = serverName.safeParse(server).success;
  const sendable = envValid && serverValid && entries.length > 0;

  // Live check, a moment after the last change.
  useEffect(() => {
    if (!sendable) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      previewEnvironment(name, env, input, controller.signal).then(setPreview, (e: unknown) => {
        if (controller.signal.aborted) return;
        setPreview({
          valid: false,
          problems: [e instanceof ApiError ? e.message : 'The check failed.'],
        });
      });
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [name, env, input, sendable]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const result = await saveEnvironment(name, env, input);
      setRevision(result.revision);
      setSaved(result.revision);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Saving failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title={name}>
        Deploy settings per environment. Every save is a new numbered revision.{' '}
        <Link to="/apps" className="text-teal-700 underline">
          All apps
        </Link>
      </PageHeader>

      {error ? (
        <p role="alert" className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}

      <div className="mb-6 grid max-w-3xl gap-4 sm:grid-cols-4">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Environment</span>
          <input
            value={env}
            onChange={(e) => {
              setEnv(e.target.value);
            }}
            className={field}
            spellCheck={false}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">Server</span>
          {servers.length > 0 ? (
            <select
              value={server}
              onChange={(e) => {
                setServer(e.target.value);
              }}
              className={field}
            >
              <option value="">Choose a server…</option>
              {/* A saved server that is gone or not ready stays visible, so it can be seen and changed. */}
              {servers.some((srv) => srv.name === server) || server === '' ? null : (
                <option value={server}>{server} (unknown)</option>
              )}
              {servers.map((srv) => (
                <option key={srv.name} value={srv.name} disabled={srv.status !== 'ready'}>
                  {`${srv.name}: ${srv.placement === 'public_ip' ? 'public IP' : 'private + ALB'}, ${srv.instanceType}, ${srv.status}`}
                </option>
              ))}
            </select>
          ) : (
            <input
              value={server}
              onChange={(e) => {
                setServer(e.target.value);
              }}
              className={field}
              placeholder="web-1"
              spellCheck={false}
            />
          )}
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">Port</span>
          <input
            type="number"
            min={1024}
            max={65535}
            value={port}
            onChange={(e) => {
              setPort(Number(e.target.value));
            }}
            className={field}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">Memory (MB)</span>
          <input
            type="number"
            min={64}
            max={8192}
            value={memoryMb}
            onChange={(e) => {
              setMemoryMb(Number(e.target.value));
            }}
            className={field}
          />
        </label>
      </div>

      {modules === null ? (
        error ? null : (
          <p className="text-sm text-slate-500">Loading…</p>
        )
      ) : (
        <Builder modules={modules} entries={entries} onChange={setEntries} disabled={!canSave} />
      )}

      <section aria-label="Check" className="mt-6 max-w-3xl">
        {!sendable ? (
          <p className="text-sm text-slate-500">
            Enter a valid environment name and server name to check the pipeline.
          </p>
        ) : preview === null ? (
          <p className="text-sm text-slate-500">Checking…</p>
        ) : preview.valid ? (
          <>
            <p role="status" className="text-sm font-medium text-teal-800">
              The pipeline is valid.
            </p>
            <details className="mt-2">
              <summary className="cursor-pointer text-sm text-slate-700">
                Workflow that will be pushed
              </summary>
              <pre className="mt-2 max-h-96 overflow-auto rounded-md bg-slate-900 p-3 text-xs text-slate-100">
                {preview.workflow}
              </pre>
            </details>
          </>
        ) : (
          <ul
            role="alert"
            className="list-disc rounded-md bg-amber-50 py-2 pl-8 pr-3 text-sm text-amber-900"
          >
            {preview.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
      </section>

      <div className="mt-6 flex items-center gap-4">
        <button
          type="button"
          disabled={!canSave || saving || !preview?.valid}
          onClick={() => void save()}
          className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save revision'}
        </button>
        {saved !== null ? (
          <span role="status" className="text-sm text-teal-800">
            Saved as revision {saved}.
          </span>
        ) : null}
        {saved === null && revision !== null ? (
          <span className="text-sm text-slate-600">Current revision: {revision}</span>
        ) : null}
        {!canSave ? (
          <span className="text-sm text-slate-500">Viewers can look but not save.</span>
        ) : null}
      </div>
      {revision !== null && envValid ? (
        <OperatePanel
          key={`op-${env}`}
          app={name}
          env={env}
          isAdmin={roleAtLeast(user.role, 'admin')}
          canViewLogs={roleAtLeast(user.role, 'developer')}
        />
      ) : null}
      <RunsPanel app={name} />
      <ConfigPanel app={name} canEdit={canSave} />
      {revision !== null && envValid ? (
        <RuntimePanel key={env} app={name} env={env} canEdit={canSave} />
      ) : null}

      {roleAtLeast(user.role, 'admin') && (revision !== null || saved !== null) ? (
        <ApplyPanel key={env} app={name} env={env} />
      ) : null}
      {roleAtLeast(user.role, 'admin') ? <DeletePanel app={name} /> : null}
    </>
  );
}
