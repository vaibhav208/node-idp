import { PageHeader } from './PageHeader.tsx';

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
