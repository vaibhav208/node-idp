import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RunsPanel } from './RunsPanel.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const run = (id: number, status: string, conclusion: string | null) => ({
  id,
  status,
  conclusion,
  url: `https://github.com/node-idp-apps/hello/actions/runs/${id}`,
  sha: 'abcdef1234567',
  branch: 'main',
  createdAt: '2026-12-13T10:00:00Z',
});
const json = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );

describe('RunsPanel', () => {
  it('shows each run with a plain status and a link, and keeps polling while one is running', async () => {
    const answers = [
      { runs: [run(2, 'in_progress', null), run(1, 'completed', 'failure')] },
      { runs: [run(2, 'completed', 'success'), run(1, 'completed', 'failure')] },
    ];
    const fetchMock = vi.fn(() => json(answers.shift() ?? answers[0]));
    vi.stubGlobal('fetch', fetchMock);
    render(<RunsPanel app="hello" pollMs={20} />);
    expect(await screen.findByText('running')).toBeDefined();
    expect(screen.getByText('failure')).toBeDefined();
    expect(await screen.findByText('succeeded')).toBeDefined();
    const links = screen.getAllByRole('link', { name: 'Open on GitHub' });
    expect(links[0]?.getAttribute('href')).toBe(
      'https://github.com/node-idp-apps/hello/actions/runs/2',
    );
    expect(screen.getAllByText('abcdef1')).toHaveLength(2);
    const calls = fetchMock.mock.calls.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('says so when there are no runs yet', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ runs: [] })),
    );
    render(<RunsPanel app="hello" />);
    expect(await screen.findByText(/No runs yet/)).toBeDefined();
  });
});
