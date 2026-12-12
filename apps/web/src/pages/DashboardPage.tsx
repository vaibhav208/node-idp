import { useEffect, useState } from 'react';
import type { HealthResponse, ReadinessResponse } from '@idp/contracts';

import { ApiError, getHealth, getReadiness } from '../api/client.ts';
import { PageHeader } from './PageHeader.tsx';

const REFRESH_MS = 10_000;

type Status =
  | { kind: 'loading' }
  | { kind: 'ok'; health: HealthResponse; readiness: ReadinessResponse }
  | { kind: 'error'; message: string };

export function DashboardPage() {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const [health, readiness] = await Promise.all([
          getHealth(controller.signal),
          getReadiness(controller.signal),
        ]);
        setStatus({ kind: 'ok', health, readiness });
      } catch (error) {
        if (controller.signal.aborted) return;
        setStatus({
          kind: 'error',
          message: error instanceof ApiError ? error.message : 'Unexpected error.',
        });
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  return (
    <>
      <PageHeader title="Dashboard">Platform status, refreshed every 10 seconds.</PageHeader>
      <section aria-label="Platform status" className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <StatusCard title="API">
          {status.kind === 'loading' && <span className="text-slate-500">Checking…</span>}
          {status.kind === 'error' && <Badge tone="bad">{status.message}</Badge>}
          {status.kind === 'ok' && (
            <>
              <Badge tone="good">up</Badge>
              <span className="ml-2 text-sm text-slate-600">
                v{status.health.version} · up {formatUptime(status.health.uptimeSeconds)}
              </span>
            </>
          )}
        </StatusCard>
        <StatusCard title="Database">
          {status.kind === 'loading' && <span className="text-slate-500">Checking…</span>}
          {status.kind === 'error' && <span className="text-slate-500">unknown</span>}
          {status.kind === 'ok' &&
            (status.readiness.checks.database === 'ok' ? (
              <Badge tone="good">ready</Badge>
            ) : (
              <Badge tone="bad">not ready</Badge>
            ))}
        </StatusCard>
      </section>
    </>
  );
}

function StatusCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="mb-2 text-sm font-medium text-slate-500">{title}</h2>
      <div className="flex items-center">{children}</div>
    </div>
  );
}

function Badge({ tone, children }: { tone: 'good' | 'bad'; children: React.ReactNode }) {
  const colors = tone === 'good' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700';
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-sm font-medium ${colors}`}>{children}</span>
  );
}

export function formatUptime(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400)
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86_400)}d ${Math.floor((seconds % 86_400) / 3600)}h`;
}
