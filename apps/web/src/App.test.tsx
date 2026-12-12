import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from './App.tsx';
import { formatUptime } from './pages/DashboardPage.tsx';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function json(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('routes', () => {
  it('shows the five wizard steps on /apps/new', () => {
    vi.stubGlobal('fetch', vi.fn());
    renderAt('/apps/new');
    expect(screen.getByRole('heading', { level: 1, name: 'New app' })).toBeDefined();
    const steps = screen.getAllByRole('listitem').map((li) => li.querySelector('h2')?.textContent);
    expect(steps).toEqual(['Upload code', 'Pipeline', 'Server', 'Review', 'Apply']);
  });

  it('marks the current page in the navigation', () => {
    renderAt('/servers');
    expect(screen.getByRole('link', { name: 'Servers' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBeNull();
  });

  it('shows a not-found page for unknown paths', () => {
    renderAt('/nope');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeDefined();
  });
});

describe('dashboard', () => {
  it('shows API and database status from the API', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.endsWith('/healthz')
          ? json(200, { status: 'ok', service: 'api', version: '1.2.3', uptimeSeconds: 125 })
          : json(200, { status: 'ready', checks: { database: 'ok' } }),
      ),
    );
    renderAt('/');
    expect(await screen.findByText('up')).toBeDefined();
    expect(screen.getByText('v1.2.3 · up 2m')).toBeDefined();
    expect(screen.getByText('ready')).toBeDefined();
  });

  it('shows the database as not ready when /readyz answers 503', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.endsWith('/healthz')
          ? json(200, { status: 'ok', service: 'api', version: '1.2.3', uptimeSeconds: 5 })
          : json(503, { status: 'not_ready', checks: { database: 'fail' } }),
      ),
    );
    renderAt('/');
    expect(await screen.findByText('not ready')).toBeDefined();
  });

  it('says so when the API is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
    );
    renderAt('/');
    expect(await screen.findByText('The API is unreachable.')).toBeDefined();
  });
});

describe('formatUptime', () => {
  it.each([
    [5, '5s'],
    [125, '2m'],
    [3 * 3600 + 120, '3h 2m'],
    [2 * 86_400 + 3600, '2d 1h'],
  ])('%i seconds → %s', (seconds, text) => {
    expect(formatUptime(seconds)).toBe(text);
  });
});
