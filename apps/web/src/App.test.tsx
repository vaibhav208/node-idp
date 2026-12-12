import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from './App.tsx';
import { formatUptime } from './pages/DashboardPage.tsx';
import { LOGIN_ERROR_TEXT } from './pages/LoginPage.tsx';

const ADMIN = {
  id: '01937a4e-0000-7000-8000-000000000001',
  githubLogin: 'owner',
  name: 'Org Owner',
  role: 'admin',
};
const VIEWER = {
  ...ADMIN,
  id: '01937a4e-0000-7000-8000-000000000002',
  githubLogin: 'dev',
  name: null,
  role: 'viewer',
};

function json(status: number, body?: unknown) {
  return Promise.resolve(
    new Response(body === undefined ? null : JSON.stringify(body), { status }),
  );
}

type Handler = (init: RequestInit | undefined) => Promise<Response>;

/** Fake API: "METHOD /path" → handler. /auth/me answers as `user` (null = signed out). */
function stubApi(user: object | null, routes: Record<string, Handler> = {}) {
  const calls: { method: string; url: string; body: string }[] = [];
  const all: Record<string, Handler> = {
    'GET /api/auth/me': () =>
      user
        ? json(200, { user })
        : json(401, {
            error: { code: 'UNAUTHORIZED', message: 'Sign in required', requestId: 'r' },
          }),
    'GET /api/healthz': () =>
      json(200, { status: 'ok', service: 'api', version: '1.2.3', uptimeSeconds: 125 }),
    'GET /api/readyz': () => json(200, { status: 'ready', checks: { database: 'ok' } }),
    ...routes,
  };
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : '' });
    const handler = all[`${method} ${url}`];
    return handler
      ? handler(init)
      : json(404, { error: { code: 'NOT_FOUND', message: 'Route not found', requestId: 'r' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls };
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('routes', () => {
  it('shows the five wizard steps on /apps/new', async () => {
    stubApi(ADMIN);
    renderAt('/apps/new');
    expect(await screen.findByRole('heading', { level: 1, name: 'New app' })).toBeDefined();
    const main = screen.getByRole('main');
    const steps = within(main)
      .getAllByRole('listitem')
      .map((li) => li.querySelector('h2')?.textContent);
    expect(steps).toEqual(['Upload code', 'Pipeline', 'Server', 'Review', 'Apply']);
  });

  it('marks the current page in the navigation', async () => {
    stubApi(ADMIN);
    renderAt('/servers');
    const link = await screen.findByRole('link', { name: 'Servers' });
    expect(link.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBeNull();
  });

  it('shows a not-found page for unknown paths', async () => {
    stubApi(ADMIN);
    renderAt('/nope');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeDefined();
  });
});

describe('sign-in', () => {
  it('sends a signed-out visitor to /login, with a link to GitHub sign-in', async () => {
    stubApi(null);
    renderAt('/apps');
    const link = await screen.findByRole('link', { name: 'Sign in with GitHub' });
    expect(link.getAttribute('href')).toBe('/api/auth/github/login');
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it.each(Object.entries(LOGIN_ERROR_TEXT))('explains the login error %s', async (code, text) => {
    stubApi(null);
    renderAt(`/login?error=${code}`);
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });

  it('never shows text from the URL, only fixed messages', async () => {
    stubApi(null);
    renderAt('/login?error=%3Cb%3Ehacked%3C%2Fb%3E');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(LOGIN_ERROR_TEXT.failed);
    expect(document.body.textContent).not.toContain('hacked');
  });

  it('sends a signed-in user away from /login', async () => {
    stubApi(ADMIN);
    renderAt('/login');
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeDefined();
  });

  it('shows who is signed in, and signs out', async () => {
    const { calls } = stubApi(ADMIN, { 'POST /api/auth/logout': () => json(204) });
    renderAt('/');
    expect(await screen.findByText('owner')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toBeDefined();
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/auth/logout')).toBe(true);
  });

  it('offers a retry when the session check fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
    );
    renderAt('/');
    expect(await screen.findByText('The API is unreachable.')).toBeDefined();

    stubApi(ADMIN);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeDefined();
  });
});

describe('roles', () => {
  it('shows the Users page only to admins', async () => {
    stubApi(VIEWER);
    renderAt('/users');
    expect(await screen.findByRole('heading', { name: 'Not allowed' })).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Users' })).toBeNull();
  });

  it("lets an admin change another user's role, but not their own", async () => {
    const { calls } = stubApi(ADMIN, {
      'GET /api/users': () =>
        json(200, {
          users: [
            { ...ADMIN, createdAt: '2026-12-13T08:00:00.000Z' },
            { ...VIEWER, createdAt: '2026-12-13T09:00:00.000Z' },
          ],
        }),
      [`PATCH /api/users/${VIEWER.id}`]: () => json(200, { ...VIEWER, role: 'developer' }),
    });
    renderAt('/users');

    const select = await screen.findByRole('combobox', { name: 'Role of dev' });
    expect(screen.queryByRole('combobox', { name: 'Role of owner' })).toBeNull();
    expect(screen.getByText('admin (you)')).toBeDefined();

    fireEvent.change(select, { target: { value: 'developer' } });
    await vi.waitFor(() => {
      expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Role of dev' }).value).toBe(
        'developer',
      );
    });
    expect(calls.find((c) => c.method === 'PATCH')?.body).toBe('{"role":"developer"}');
  });

  it('shows the API error when a role change is refused', async () => {
    stubApi(ADMIN, {
      'GET /api/users': () =>
        json(200, { users: [{ ...VIEWER, createdAt: '2026-12-13T09:00:00.000Z' }] }),
      [`PATCH /api/users/${VIEWER.id}`]: () =>
        json(403, {
          error: { code: 'FORBIDDEN', message: 'Requires the admin role', requestId: 'r' },
        }),
    });
    renderAt('/users');
    fireEvent.change(await screen.findByRole('combobox', { name: 'Role of dev' }), {
      target: { value: 'admin' },
    });
    expect((await screen.findByRole('alert')).textContent).toBe('Requires the admin role');
  });
});

describe('dashboard', () => {
  it('shows API and database status from the API', async () => {
    stubApi(ADMIN);
    renderAt('/');
    expect(await screen.findByText('up')).toBeDefined();
    expect(screen.getByText('v1.2.3 · up 2m')).toBeDefined();
    expect(screen.getByText('ready')).toBeDefined();
  });

  it('shows the database as not ready when /readyz answers 503', async () => {
    stubApi(ADMIN, {
      'GET /api/readyz': () => json(503, { status: 'not_ready', checks: { database: 'fail' } }),
    });
    renderAt('/');
    expect(await screen.findByText('not ready')).toBeDefined();
  });

  it('says so when the API is unreachable (after sign-in)', async () => {
    stubApi(ADMIN, {
      'GET /api/healthz': () => Promise.reject(new TypeError('fetch failed')),
      'GET /api/readyz': () => Promise.reject(new TypeError('fetch failed')),
    });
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
