import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OperatePanel } from './OperatePanel.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
const STATUS = {
  state: 'up',
  url: 'http://alb.example/hello/',
  statusCode: 200,
  checkedAt: '2026-12-13T12:00:00Z',
};

describe('OperatePanel', () => {
  it('shows the status and URL; rolling back needs a second click and is admin only', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (init?.method === 'POST')
          return json(200, { toSha: 'previous', finishedAt: '2026-12-13T12:01:00Z' });
        return json(200, STATUS);
      }),
    );
    render(<OperatePanel app="hello" env="dev" isAdmin />);
    expect(await screen.findByText('up')).toBeDefined();
    expect(screen.getByRole('link', { name: 'http://alb.example/hello/' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Roll back to the previous release' }));
    expect(calls.filter((c) => c.startsWith('POST'))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, roll back' }));
    expect(await screen.findByText('Rolled back to the previous release.')).toBeDefined();
    expect(calls.filter((c) => c.startsWith('POST'))).toEqual([
      'POST /api/apps/hello/environments/dev/rollback',
    ]);
  });

  it('hides rollback from non-admins and shows a down app', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json(200, { ...STATUS, state: 'down', statusCode: 503 })),
    );
    render(<OperatePanel app="hello" env="dev" isAdmin={false} />);
    expect(await screen.findByText('down')).toBeDefined();
    expect(screen.queryByRole('button', { name: /roll back/i })).toBeNull();
  });
});
