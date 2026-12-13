import { INSTANCE_TYPES, roleAtLeast, serverName } from '@idp/contracts';
import type { ServerSummary } from '@idp/contracts';
import { useCallback, useEffect, useState } from 'react';

import { ApiError, createServer, deleteServer, listServers } from '../api/client.ts';
import { useUser } from '../auth/AuthContext.tsx';
import { PageHeader } from './PageHeader.tsx';

const POLL_MS = 5000;
const BUSY = new Set(['pending', 'provisioning', 'deleting']);
const field = 'rounded-md border border-slate-300 px-3 py-2 text-sm';

const STATUS_STYLE: Record<ServerSummary['status'], string> = {
  pending: 'bg-slate-100 text-slate-700',
  provisioning: 'bg-amber-100 text-amber-900',
  ready: 'bg-teal-100 text-teal-900',
  failed: 'bg-red-100 text-red-800',
  deleting: 'bg-amber-100 text-amber-900',
  deleted: 'bg-slate-100 text-slate-500',
};

export function ServersPage() {
  const user = useUser();
  const isAdmin = roleAtLeast(user.role, 'admin');
  const [servers, setServers] = useState<ServerSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [placement, setPlacement] = useState<'private_alb' | 'public_ip'>('private_alb');
  const [instanceType, setInstanceType] = useState<string>('t3.micro');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setServers(await listServers());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load servers.');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    listServers(controller.signal).then(setServers, (e: unknown) => {
      if (!controller.signal.aborted)
        setError(e instanceof ApiError ? e.message : 'Failed to load servers.');
    });
    return () => {
      controller.abort();
    };
  }, []);

  // Terraform takes minutes: keep looking while anything is changing.
  const changing = servers?.some((s) => BUSY.has(s.status)) ?? false;
  useEffect(() => {
    if (!changing) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [changing, load]);

  const nameOk = serverName.min(3).max(40).safeParse(name).success;

  async function create(event: React.SyntheticEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createServer({ name, placement, instanceType });
      setName('');
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to create the server.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(server: string) {
    setError(null);
    try {
      await deleteServer(server);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to delete the server.');
    }
  }

  return (
    <>
      <PageHeader title="Servers">
        Node hosts (EC2 + PM2 + Nginx) and the apps each one runs. Creating one takes a few minutes.
      </PageHeader>
      {error ? (
        <p role="alert" className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}

      {servers === null ? (
        error ? null : (
          <p className="text-sm text-slate-500">Loading…</p>
        )
      ) : servers.length === 0 ? (
        <div className="max-w-3xl rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-slate-600">
          No servers yet.
        </div>
      ) : (
        <table className="w-full max-w-3xl border-collapse overflow-hidden rounded-lg border border-slate-200 bg-white text-left text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="px-4 py-2 font-medium">Server</th>
              <th className="px-4 py-2 font-medium">Placement</th>
              <th className="px-4 py-2 font-medium">Type</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">Apps</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {servers.map((s) => (
              <tr key={s.name} className="border-t border-slate-200">
                <td className="px-4 py-2 font-medium">{s.name}</td>
                <td className="px-4 py-2">
                  {s.placement === 'private_alb' ? 'Private + ALB' : 'Public IP'}
                </td>
                <td className="px-4 py-2">{s.instanceType}</td>
                <td className="px-4 py-2">
                  <span className={`rounded px-2 py-0.5 text-xs ${STATUS_STYLE[s.status]}`}>
                    {s.status}
                  </span>
                </td>
                <td className="px-4 py-2">{s.environments}</td>
                <td className="px-4 py-2 text-right">
                  {isAdmin && (s.status === 'ready' || s.status === 'failed') ? (
                    <button
                      type="button"
                      disabled={s.environments > 0}
                      title={s.environments > 0 ? 'Apps still use this server' : undefined}
                      onClick={() => void remove(s.name)}
                      className="text-sm text-red-700 hover:underline disabled:text-slate-400 disabled:no-underline"
                    >
                      Delete {s.name}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {isAdmin ? (
        <form
          onSubmit={(e) => void create(e)}
          aria-label="New server"
          className="mt-6 flex max-w-3xl flex-wrap items-end gap-3"
        >
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">Name</span>
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
              placeholder="web-1"
              className={field}
            />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">Placement</span>
            <select
              value={placement}
              onChange={(e) => {
                setPlacement(e.target.value === 'public_ip' ? 'public_ip' : 'private_alb');
              }}
              className={field}
            >
              <option value="private_alb">Private + ALB</option>
              <option value="public_ip">Public IP</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">Instance type</span>
            <select
              value={instanceType}
              onChange={(e) => {
                setInstanceType(e.target.value);
              }}
              className={field}
            >
              {INSTANCE_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={busy || !nameOk}
            className="rounded-md bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50"
          >
            Create server
          </button>
        </form>
      ) : (
        <p className="mt-6 text-sm text-slate-500">Only admins can create or delete servers.</p>
      )}
    </>
  );
}
