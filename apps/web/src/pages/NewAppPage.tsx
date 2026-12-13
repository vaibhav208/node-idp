import { appName, environmentName, INSTANCE_TYPES, roleAtLeast, serverName } from '@idp/contracts';
import type { ModuleInfo, PreviewResponse, ServerSummary } from '@idp/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, SyntheticEvent } from 'react';
import { Link } from 'react-router';

import {
  ApiError,
  createApp,
  createServer,
  listModules,
  listServers,
  previewEnvironment,
  putAppConfig,
  putRuntimeConfig,
  saveEnvironment,
  startApply,
  getApply,
} from '../api/client.ts';
import type { EnvironmentInput } from '../api/client.ts';
import { useUser } from '../auth/AuthContext.tsx';
import { Builder, newEntry } from '../pipeline/Builder.tsx';
import type { PipelineEntry } from '../pipeline/Builder.tsx';
import { ConfigEditor } from '../pipeline/ConfigEditor.tsx';
import type { ConfigItem } from '../pipeline/ConfigEditor.tsx';
import { PageHeader } from './PageHeader.tsx';

/** The ZIP can't be bigger than the API accepts (MAX_UPLOAD_MB, default 50). */
const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const DEFAULT_PIPELINE = ['setup-node', 'install-deps', 'test', 'upload-artifact'];
const PREVIEW_DELAY_MS = 400;
const NEW_SERVER = '__new__';

/** Waits are overridable so tests don't sit through real provisioning times. */
export const timing = { pollMs: 5000, serverWaitMs: 20 * 60_000 };

const field = 'w-full rounded-md border border-slate-300 px-3 py-2 text-sm';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type StepId = 'repo' | 'server' | 'save' | 'config' | 'runtime' | 'apply';
type StepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
const STEP_TITLES: Record<StepId, string> = {
  repo: 'Create the GitHub repository with your code',
  server: 'Create the server',
  save: 'Save the pipeline and deploy settings',
  config: 'Save variables and secrets',
  runtime: 'Save runtime settings',
  apply: 'Apply: deploy role, route, workflow and first run',
};
const STEP_ORDER: StepId[] = ['repo', 'server', 'save', 'config', 'runtime', 'apply'];

function Section({
  number,
  title,
  children,
}: {
  readonly number: number;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="mb-5 max-w-3xl rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 className="mb-3 font-medium">
        {number}. {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * The whole journey on one page: fill everything in, then one button creates the repo,
 * the server (if new), saves the settings and applies. Nothing is created before that.
 */
export function NewAppPage() {
  const user = useUser();
  const isAdmin = roleAtLeast(user.role, 'admin');

  // 1. Code
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  // 2. Pipeline
  const [modules, setModules] = useState<ModuleInfo[] | null>(null);
  const [entries, setEntries] = useState<PipelineEntry[]>([]);
  // 3. Server
  const [servers, setServers] = useState<ServerSummary[] | null>(null);
  const [serverChoice, setServerChoice] = useState('');
  const [newServer, setNewServer] = useState('web-1');
  const [placement, setPlacement] = useState<'private_alb' | 'public_ip'>('private_alb');
  const [instanceType, setInstanceType] = useState<string>('t3.micro');
  const [env, setEnv] = useState('dev');
  const [port, setPort] = useState(3001);
  const [memoryMb, setMemoryMb] = useState(256);
  // 4. Variables and secrets (optional)
  const [config, setConfig] = useState<ConfigItem[]>([]);
  const [runtime, setRuntime] = useState<ConfigItem[]>([]);
  // 5. Review
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  // Running
  const [steps, setSteps] = useState<Record<StepId, StepState>>({
    repo: 'pending',
    server: 'pending',
    save: 'pending',
    config: 'pending',
    runtime: 'pending',
    apply: 'pending',
  });
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [finished, setFinished] = useState<string | null>(null);
  // Steps already completed stay done when the user retries after a failure.
  const done = useRef(new Set<StepId>());

  useEffect(() => {
    const controller = new AbortController();
    listModules(controller.signal).then(
      (list) => {
        setModules(list);
        setEntries(DEFAULT_PIPELINE.map((id) => newEntry(id)));
      },
      (e: unknown) => {
        if (!controller.signal.aborted)
          setLoadError(e instanceof ApiError ? e.message : 'Failed to load the modules.');
      },
    );
    listServers(controller.signal).then(
      (list) => {
        setServers(list);
        const ready = list.filter((s) => s.status === 'ready');
        setServerChoice(ready[0]?.name ?? NEW_SERVER);
      },
      () => {
        setServers([]);
        setServerChoice(NEW_SERVER);
      },
    );
    return () => {
      controller.abort();
    };
  }, []);

  const ready = (servers ?? []).filter((s) => s.status === 'ready');
  const creatingServer = serverChoice === NEW_SERVER;
  const serverToUse = creatingServer ? newServer : serverChoice;

  const nameOk = appName.safeParse(name).success;
  const envOk = environmentName.safeParse(env).success;
  const serverOk = serverName.min(3).max(40).safeParse(serverToUse).success;
  const input: EnvironmentInput = useMemo(
    () => ({
      server: serverToUse,
      port,
      memoryMb,
      pipeline: entries.map((e) => ({ id: e.id, params: { ...e.params } })),
    }),
    [serverToUse, port, memoryMb, entries],
  );
  const sendable = nameOk && envOk && serverOk && entries.length > 0;

  // Live check of the pipeline (no repo needed: nothing is saved).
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

  const set = (id: StepId, state: StepState) => {
    setSteps((current) => ({ ...current, [id]: state }));
  };

  async function waitForServer(server: string): Promise<void> {
    const deadline = Date.now() + timing.serverWaitMs;
    for (;;) {
      const found = (await listServers()).find((s) => s.name === server);
      if (found?.status === 'ready') return;
      if (found?.status === 'failed') throw new Error('The server could not be created.');
      if (Date.now() > deadline) throw new Error('The server is taking too long. Check Servers.');
      await sleep(timing.pollMs);
    }
  }

  async function run(step: StepId, work: () => Promise<void>) {
    if (done.current.has(step)) return;
    set(step, 'running');
    try {
      await work();
    } catch (e) {
      set(step, 'failed');
      throw e;
    }
    done.current.add(step);
    set(step, 'done');
  }

  async function submit(event: SyntheticEvent) {
    event.preventDefault();
    if (running) return;
    setError(null);
    if (!nameOk) {
      setError(
        'Name: 3-40 characters, lowercase letters, digits and dashes, starting with a letter.',
      );
      return;
    }
    if (!file) {
      setError('Choose the ZIP file of your app.');
      return;
    }
    if (file.size > MAX_ZIP_BYTES) {
      setError('That file is too large.');
      return;
    }
    if (!sendable || !preview?.valid) {
      setError('Fix the pipeline and server settings first (see Review).');
      return;
    }
    setRunning(true);
    try {
      await run('repo', async () => {
        await createApp(name, file);
      });
      if (creatingServer) {
        await run('server', async () => {
          await createServer({ name: newServer, placement, instanceType });
          await waitForServer(newServer);
        });
      } else {
        set('server', 'skipped');
      }
      await run('save', async () => {
        await saveEnvironment(name, env, input);
      });
      if (config.length > 0) {
        await run('config', async () => {
          const variables = Object.fromEntries(
            config.filter((c) => c.kind === 'variable').map((c) => [c.name, c.value ?? '']),
          );
          const secrets = Object.fromEntries(
            config.filter((c) => c.kind === 'secret').map((c) => [c.name, c.value ?? '']),
          );
          await putAppConfig(name, { variables, secrets });
        });
      } else {
        set('config', 'skipped');
      }
      if (runtime.length > 0) {
        await run('runtime', async () => {
          const pick = (kind: 'variable' | 'secret') =>
            Object.fromEntries(
              runtime.filter((c) => c.kind === kind).map((c) => [c.name, c.value ?? '']),
            );
          await putRuntimeConfig(name, env, {
            variables: pick('variable'),
            secrets: pick('secret'),
          });
        });
      } else {
        set('runtime', 'skipped');
      }
      if (isAdmin) {
        await run('apply', async () => {
          let run = await startApply(name, env);
          while (run.state === 'running') {
            await sleep(timing.pollMs);
            run = (await getApply(name, env)) ?? run;
          }
          if (run.state === 'failed') throw new Error(run.error ?? 'Apply failed.');
        });
        setFinished('applied');
      } else {
        set('apply', 'skipped');
        setFinished('saved');
      }
    } catch (e) {
      setError(
        e instanceof ApiError || e instanceof Error
          ? e.message
          : 'Something went wrong. Try again.',
      );
    } finally {
      setRunning(false);
    }
  }

  const canStart = roleAtLeast(user.role, 'developer');
  // A field is locked once the step that used it has finished (or while working), not before:
  // after a failure the user can still fix the settings and try again.
  const lockCode = running || steps.repo === 'done';
  const lockServer = running || steps.server === 'done';
  const lockSettings = running || steps.save === 'done';
  const lockConfig = running || steps.config === 'done';
  const lockRuntime = running || steps.runtime === 'done';
  const started = running || STEP_ORDER.some((s) => steps[s] !== 'pending');

  return (
    <>
      <PageHeader title="New app">
        Fill in everything below, then create. Nothing is created until the last button.
      </PageHeader>
      {loadError ? (
        <p role="alert" className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {loadError}
        </p>
      ) : null}
      <form onSubmit={(e) => void submit(e)}>
        <Section number={1} title="Upload code">
          <label className="mb-3 block text-sm">
            <span className="mb-1 block font-medium">App name</span>
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
              autoComplete="off"
              spellCheck={false}
              disabled={lockCode}
              className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono"
              placeholder="my-app"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">App ZIP (package.json at the top)</span>
            <span
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => {
                setDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (!lockCode) setFile(e.dataTransfer.files[0] ?? null);
              }}
              className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center focus-within:ring-2 focus-within:ring-teal-600 ${
                dragging
                  ? 'border-teal-600 bg-teal-50'
                  : 'border-slate-300 bg-slate-50 hover:bg-slate-100'
              }`}
            >
              <input
                type="file"
                accept=".zip,application/zip"
                disabled={lockCode}
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                }}
                className="sr-only"
              />
              {file ? (
                <span className="font-mono text-slate-800">
                  {file.name} <span className="text-slate-500">({formatSize(file.size)})</span>
                </span>
              ) : (
                <span className="text-slate-600">Drop your ZIP here, or</span>
              )}
              <span className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 shadow-sm">
                {file ? 'Choose another file' : 'Choose file'}
              </span>
            </span>
          </label>
        </Section>

        <Section number={2} title="Pipeline">
          {modules === null ? (
            loadError ? null : (
              <p className="text-sm text-slate-500">Loading…</p>
            )
          ) : (
            <Builder
              modules={modules}
              entries={entries}
              onChange={setEntries}
              disabled={lockSettings}
            />
          )}
        </Section>

        <Section number={3} title="Server">
          <div className="grid gap-4 sm:grid-cols-4">
            <label className="text-sm sm:col-span-2">
              <span className="mb-1 block font-medium">Run on</span>
              <select
                value={serverChoice}
                onChange={(e) => {
                  setServerChoice(e.target.value);
                }}
                disabled={lockServer || lockSettings || servers === null}
                className={field}
              >
                {ready.map((s) => (
                  <option key={s.name} value={s.name}>
                    {`${s.name} (${s.placement === 'public_ip' ? 'public IP' : 'private + ALB'}, ${s.instanceType}, ${String(s.environments)} apps)`}
                  </option>
                ))}
                {isAdmin ? <option value={NEW_SERVER}>Create a new server…</option> : null}
              </select>
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium">Environment</span>
              <input
                value={env}
                onChange={(e) => {
                  setEnv(e.target.value);
                }}
                disabled={lockSettings}
                spellCheck={false}
                className={field}
              />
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
                disabled={lockSettings}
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
                disabled={lockSettings}
                className={field}
              />
            </label>
          </div>
          {creatingServer && isAdmin ? (
            <div className="mt-4 grid gap-4 rounded-md bg-slate-50 p-3 sm:grid-cols-3">
              <label className="text-sm">
                <span className="mb-1 block font-medium">New server name</span>
                <input
                  value={newServer}
                  onChange={(e) => {
                    setNewServer(e.target.value);
                  }}
                  disabled={lockServer}
                  spellCheck={false}
                  className={field}
                />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium">Placement</span>
                <select
                  value={placement}
                  onChange={(e) => {
                    setPlacement(e.target.value === 'public_ip' ? 'public_ip' : 'private_alb');
                  }}
                  disabled={lockServer}
                  className={field}
                >
                  <option value="private_alb">Private + ALB</option>
                  <option value="public_ip">Public IP</option>
                </select>
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium">Instance type</span>
                <select
                  value={instanceType}
                  onChange={(e) => {
                    setInstanceType(e.target.value);
                  }}
                  disabled={lockServer}
                  className={field}
                >
                  {INSTANCE_TYPES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <p className="text-xs text-slate-500 sm:col-span-3">
                Creating a server takes a few minutes and costs money while it exists.
              </p>
            </div>
          ) : null}
          {!isAdmin && ready.length === 0 && servers !== null ? (
            <p className="mt-3 text-sm text-amber-800">
              There is no ready server yet. An admin has to create one first.
            </p>
          ) : null}
        </Section>

        <Section number={4} title="Variables and secrets (optional)">
          <ConfigEditor
            items={config}
            disabled={lockConfig}
            onAdd={(item) => {
              setConfig((list) => [
                ...list.filter((c) => !(c.kind === item.kind && c.name === item.name)),
                item,
              ]);
            }}
            onRemove={(item) => {
              setConfig((list) => list.filter((c) => c !== item));
            }}
          />
          <h3 className="mb-1 mt-6 text-sm font-semibold">Runtime settings for the running app</h3>
          <p className="mb-3 text-sm text-slate-600">
            Environment variables the app itself receives (secrets are encrypted). They reach the
            server on each deploy. PORT and NODE_ENV are set by the platform.
          </p>
          <ConfigEditor
            items={runtime}
            disabled={lockRuntime}
            onAdd={(item) => {
              setRuntime((list) => [
                ...list.filter((c) => !(c.kind === item.kind && c.name === item.name)),
                item,
              ]);
            }}
            onRemove={(item) => {
              setRuntime((list) => list.filter((c) => c !== item));
            }}
          />
        </Section>

        <Section number={5} title="Review and create">
          {!sendable ? (
            <p className="text-sm text-slate-500">
              Enter a valid app name, environment and server name to check the pipeline.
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

          <p className="mt-3 text-sm text-slate-600">
            Creating will: make the GitHub repo{creatingServer ? ', create the server' : ''}, save
            the settings{config.length > 0 ? ', store the variables and secrets' : ''}
            {runtime.length > 0 ? ', save the runtime settings' : ''}
            {isAdmin
              ? ' and apply (deploy role, route, workflow, first run).'
              : '. An admin applies it afterwards.'}
          </p>

          {error ? (
            <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}
            </p>
          ) : null}

          {started ? (
            <ol aria-label="Progress" className="mt-3 space-y-1 text-sm">
              {STEP_ORDER.map((id) => (
                <li key={id} data-state={steps[id]}>
                  <span aria-hidden="true">
                    {
                      { pending: '○', running: '…', done: '✔', failed: '✘', skipped: '–' }[
                        steps[id]
                      ]
                    }{' '}
                  </span>
                  {STEP_TITLES[id]}
                  <span className="sr-only"> ({steps[id]})</span>
                </li>
              ))}
            </ol>
          ) : null}

          {finished ? (
            <p role="status" className="mt-3 text-sm text-teal-800">
              {finished === 'applied' ? 'Done. ' : 'Saved. '}
              <Link to={`/apps/${name}`} className="underline">
                Open {name}
              </Link>
            </p>
          ) : (
            <button
              type="submit"
              disabled={running || !canStart}
              className="mt-4 rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {running ? 'Working…' : error && started ? 'Try again' : 'Create and deploy'}
            </button>
          )}
        </Section>
      </form>
    </>
  );
}
