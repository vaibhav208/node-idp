import { appName } from '@idp/contracts';
import type { CreateAppResponse } from '@idp/contracts';
import { useState } from 'react';
import type { SyntheticEvent } from 'react';
import { Link } from 'react-router';

import { ApiError, createApp } from '../api/client.ts';
import { PageHeader } from './PageHeader.tsx';

/** The ZIP can't be bigger than the API accepts (MAX_UPLOAD_MB, default 50). */
const MAX_ZIP_BYTES = 50 * 1024 * 1024;

function UploadStep() {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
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
      setCreated(await createApp(name, file));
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
        <input
          type="file"
          accept=".zip,application/zip"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
          }}
          className="block w-full text-sm"
        />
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
  return (
    <>
      <PageHeader title="New app">Five steps from code to a running app.</PageHeader>
      <UploadStep />
      <ol aria-label="Steps" className="max-w-3xl space-y-3">
        {WIZARD_STEPS.map((step, index) => (
          <li key={step.id} className="flex gap-4 rounded-lg border border-slate-200 bg-white p-4">
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-slate-100 text-sm font-medium text-slate-700">
              {index + 1}
            </span>
            <div>
              <h2 className="font-medium">{step.title}</h2>
              <p className="text-sm text-slate-600">{step.detail}</p>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}
