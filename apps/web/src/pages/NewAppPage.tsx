import { appName } from '@idp/contracts';
import type { CreateAppResponse } from '@idp/contracts';
import { useState } from 'react';
import type { SyntheticEvent } from 'react';
import { Link } from 'react-router';

import { ApiError, createApp } from '../api/client.ts';
import { PageHeader } from './PageHeader.tsx';

/** The ZIP can't be bigger than the API accepts (MAX_UPLOAD_MB, default 50). */
const MAX_ZIP_BYTES = 50 * 1024 * 1024;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function UploadStep({ onCreated }: { readonly onCreated: (name: string) => void }) {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateAppResponse | null>(null);

  async function submit(event: SyntheticEvent) {
    event.preventDefault();
    setError(null);
    if (!appName.safeParse(name).success) {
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
    setBusy(true);
    try {
      const result = await createApp(name, file);
      setCreated(result);
      onCreated(result.name);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The upload failed.');
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div
        role="status"
        className="mb-6 max-w-3xl rounded-lg border border-teal-200 bg-teal-50 p-4 text-sm"
      >
        <p className="font-medium text-teal-900">
          Created <span className="font-mono">{created.name}</span> with {created.fileCount} files.
        </p>
        <p className="mt-1">
          <a
            href={created.repositoryUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="text-teal-800 underline"
          >
            Open the repository on GitHub
          </a>
          {' · '}
          <Link to="/apps" className="text-teal-800 underline">
            All apps
          </Link>
        </p>
        <Link
          to={`/apps/${created.name}`}
          className="mt-3 inline-block rounded-md bg-teal-700 px-4 py-2 font-medium text-white hover:bg-teal-800"
        >
          Next: pipeline, server and apply →
        </Link>
        {created.skipped.length > 0 ? (
          <p className="mt-2 text-slate-600">
            Left out on purpose: {created.skipped.length} entries (system files, .git, uploaded
            workflows).
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="mb-6 max-w-3xl space-y-4 rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 className="font-medium">1. Upload code</h2>
      {error ? (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      <label className="block text-sm">
        <span className="mb-1 block font-medium">App name</span>
        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          autoComplete="off"
          spellCheck={false}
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
            setFile(e.dataTransfer.files[0] ?? null);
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
      <button
        type="submit"
        disabled={busy}
        className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60"
      >
        {busy ? 'Creating the repository…' : 'Create repository'}
      </button>
    </form>
  );
}

/** The developer journey (CLAUDE.md, D29): each step is filled in by a later milestone. */
export const WIZARD_STEPS = [
  {
    id: 'upload',
    title: 'Upload code',
    detail: 'A ZIP of the Node.js app; the platform creates its GitHub repo.',
  },
  {
    id: 'pipeline',
    title: 'Pipeline',
    detail: 'Arrange CI/CD modules by drag and drop; no code to write.',
  },
  {
    id: 'server',
    title: 'Server',
    detail: 'First app: create a server. Later: share an existing one or create another (D29).',
  },
  {
    id: 'review',
    title: 'Review',
    detail: 'See the plan: repo, pipeline, server, route and deploy role.',
  },
  {
    id: 'apply',
    title: 'Apply',
    detail: 'Create everything, push the pipeline and run the first deploy.',
  },
] as const;

export function NewAppPage() {
  const [createdName, setCreatedName] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="New app">
        Five steps from code to a running app. Upload here; the pipeline, server, review and apply
        steps continue on the app's own page.
      </PageHeader>
      <UploadStep onCreated={setCreatedName} />
      <ol aria-label="Steps" className="max-w-3xl space-y-3">
        {WIZARD_STEPS.map((step, index) => {
          const done = index === 0 && createdName !== null;
          const current = index === (createdName === null ? 0 : 1);
          return (
            <li
              key={step.id}
              aria-current={current ? 'step' : undefined}
              className={`flex gap-4 rounded-lg border bg-white p-4 ${current ? 'border-teal-600' : 'border-slate-200'}`}
            >
              <span
                className={`grid size-7 shrink-0 place-items-center rounded-full text-sm font-medium ${done ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-700'}`}
              >
                {done ? '✔' : index + 1}
              </span>
              <div>
                <h2 className="font-medium">{step.title}</h2>
                <p className="text-sm text-slate-600">{step.detail}</p>
                {index > 0 && createdName !== null && index === 1 ? (
                  <Link
                    to={`/apps/${createdName}`}
                    className="mt-1 inline-block text-sm text-teal-800 underline"
                  >
                    Continue on the app page
                  </Link>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}
