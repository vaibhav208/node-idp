import { PageHeader } from './PageHeader.tsx';

export function ServersPage() {
  return (
    <>
      <PageHeader title="Servers">
        Node hosts (EC2 + PM2 + Nginx) and the apps each one runs.
      </PageHeader>
      <div className="max-w-3xl rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-slate-600">
        No servers listed yet. The inventory arrives with the servers API.
      </div>
    </>
  );
}
