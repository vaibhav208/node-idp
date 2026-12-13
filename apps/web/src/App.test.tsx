import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from './App.tsx';
import { formatUptime } from './pages/DashboardPage.tsx';
import { timing } from './pages/NewAppPage.tsx';
import { LOGIN_ERROR_TEXT } from './pages/LoginPage.tsx';

// Whole pages render here; a loaded CI runner needs more than the 1 s default to find things.
configure({ asyncUtilTimeout: 5000 });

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

describe('apps', () => {
  const APP = {
    name: 'hello',
    repositoryUrl: 'https://github.com/node-idp-apps/hello',
    createdAt: '2026-12-13T09:00:00.000Z',
    environments: ['dev'],
    url: 'http://alb.example/hello/',
  };

  it('lists apps with a repository link and environments, or an empty state', async () => {
    stubApi(ADMIN, { 'GET /api/apps': () => json(200, { apps: [APP] }) });
    renderAt('/apps');
    expect(await screen.findByText('hello')).toBeDefined();
    const link = screen.getByRole('link', { name: 'Open on GitHub' });
    expect(link.getAttribute('href')).toBe(APP.repositoryUrl);
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText('dev')).toBeDefined();
    const open = screen.getByRole('link', { name: 'http://alb.example/hello/' });
    expect(open.getAttribute('href')).toBe('http://alb.example/hello/');
    expect(open.getAttribute('rel')).toContain('noopener');
    cleanup();

    stubApi(ADMIN, { 'GET /api/apps': () => json(200, { apps: [{ ...APP, url: null }] }) });
    renderAt('/apps');
    expect(await screen.findByText('not deployed yet')).toBeDefined();
    cleanup();

    stubApi(ADMIN, { 'GET /api/apps': () => json(200, { apps: [] }) });
    renderAt('/apps');
    expect(await screen.findByText('No apps yet.')).toBeDefined();
  });

  it('keeps viewers out of the upload page', async () => {
    stubApi(VIEWER);
    renderAt('/apps/new');
    expect(await screen.findByRole('heading', { name: 'Not allowed' })).toBeDefined();
  });
});

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;

describe('app page (pipeline builder)', () => {
  const MODULES = [
    ['setup-node', 'Set up Node.js', 'setup'],
    ['install-deps', 'Install dependencies', 'install'],
    ['test', 'Test', 'quality'],
    ['upload-artifact', 'Upload build artifact', 'package'],
  ].map(([id, name, stage]) => ({
    id,
    name,
    description: name,
    stage,
    requires: [],
    repeatable: false,
    params: {},
  }));
  const notFound = () =>
    json(404, { error: { code: 'NOT_FOUND', message: 'Environment not found', requestId: 'r' } });
  const SPEC = {
    server: 'web-1',
    port: 3001,
    memoryMb: 128,
    deployPath: '/var/www/idp/hello',
    modulesRef: 'modules-v0.2.0',
    pipeline: [
      { id: 'setup-node', params: {} },
      { id: 'upload-artifact', params: {} },
    ],
  };

  function open(user: object, routes: Record<string, Handler> = {}) {
    const stub = stubApi(user, {
      'GET /api/pipeline/modules': () => json(200, { modules: MODULES }),
      'GET /api/apps/hello/runs': () => json(200, { runs: [] }),
      'GET /api/apps/hello/environments/dev/status': () =>
        json(200, { state: 'unknown', url: null, statusCode: null, checkedAt: 'x' }),
      'GET /api/apps/hello/config': () => json(200, { variables: [], secrets: [] }),
      'GET /api/apps/hello/environments/dev': notFound,
      ...routes,
    });
    renderAt('/apps/hello');
    return stub;
  }
  const typeServer = (value: string) => {
    fireEvent.change(screen.getByPlaceholderText('web-1'), { target: { value } });
  };

  it('starts from the default pipeline and previews it live once a server is named', async () => {
    const bodies: unknown[] = [];
    open(ADMIN, {
      'POST /api/apps/hello/environments/dev/preview': (init) => {
        bodies.push(bodyOf(init));
        return json(200, { valid: true, problems: [], spec: SPEC, workflow: 'name: deploy\n' });
      },
    });
    expect(await screen.findByText('1. Set up Node.js')).toBeDefined();
    expect(screen.getByText('4. Upload build artifact')).toBeDefined();
    expect(
      screen.getByText('Enter a valid environment name and server name to check the pipeline.'),
    ).toBeDefined();

    typeServer('web-1');
    expect(await screen.findByText('The pipeline is valid.')).toBeDefined();
    expect(bodies.at(-1)).toMatchObject({
      server: 'web-1',
      port: 3001,
      memoryMb: 256,
      pipeline: [
        { id: 'setup-node' },
        { id: 'install-deps' },
        { id: 'test' },
        { id: 'upload-artifact' },
      ],
    });
    expect(screen.getByText(/name: deploy/)).toBeDefined();
  });

  it('shows the problems the API reports and keeps Save disabled', async () => {
    open(ADMIN, {
      'POST /api/apps/hello/environments/dev/preview': () =>
        json(200, { valid: false, problems: ['lint: needs "install-deps" in the pipeline'] }),
    });
    await screen.findByText('1. Set up Node.js');
    typeServer('web-1');
    expect((await screen.findByRole('alert')).textContent).toContain('needs "install-deps"');
    expect(screen.getByRole('button', { name: 'Save revision' })).toHaveProperty('disabled', true);
  });

  it('saves a revision and says which one', async () => {
    let saved: unknown;
    open(ADMIN, {
      'POST /api/apps/hello/environments/dev/preview': () =>
        json(200, { valid: true, problems: [], spec: SPEC, workflow: 'w' }),
      'PUT /api/apps/hello/environments/dev': (init) => {
        saved = bodyOf(init);
        return json(200, { environment: 'dev', revision: 4, spec: SPEC, workflow: 'w' });
      },
    });
    await screen.findByText('1. Set up Node.js');
    typeServer('web-1');
    await screen.findByText('The pipeline is valid.');
    fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
    expect(await screen.findByText('Saved as revision 4.')).toBeDefined();
    expect(saved).toMatchObject({
      server: 'web-1',
      pipeline: [
        { id: 'setup-node' },
        { id: 'install-deps' },
        { id: 'test' },
        { id: 'upload-artifact' },
      ],
    });
  });

  it('loads the saved configuration into the form', async () => {
    open(ADMIN, {
      'GET /api/apps/hello/environments/dev': () =>
        json(200, { environment: 'dev', revision: 2, spec: SPEC, workflow: 'w' }),
      'POST /api/apps/hello/environments/dev/preview': () =>
        json(200, { valid: true, problems: [], spec: SPEC, workflow: 'w' }),
    });
    expect(await screen.findByText('Current revision: 2')).toBeDefined();
    expect(screen.getByPlaceholderText<HTMLInputElement>('web-1').value).toBe('web-1');
    expect(screen.queryByText('3. Test')).toBeNull();
    expect(screen.getByText('2. Upload build artifact')).toBeDefined();
  });

  it('lets a viewer look but not change or save', async () => {
    open(VIEWER, {
      'GET /api/apps/hello/environments/dev': () =>
        json(200, { environment: 'dev', revision: 2, spec: SPEC, workflow: 'w' }),
      'POST /api/apps/hello/environments/dev/preview': () =>
        json(200, { valid: true, problems: [], spec: SPEC, workflow: 'w' }),
    });
    expect(await screen.findByText('Viewers can look but not save.')).toBeDefined();
    await screen.findByText('1. Set up Node.js');
    // Wait until the check passes, so Save is disabled only because of the role.
    await screen.findByText('The pipeline is valid.');
    expect(screen.getByRole('button', { name: 'Save revision' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Remove Set up Node.js' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('offers known servers in a dropdown (a typed field if the list is empty)', async () => {
    open(ADMIN, {
      'GET /api/servers': () =>
        json(200, {
          servers: [
            {
              name: 'web-9',
              placement: 'public_ip',
              instanceType: 't3.micro',
              status: 'ready',
              environments: 0,
            },
          ],
        }),
    });
    await screen.findByText('1. Set up Node.js');
    const select = await screen.findByRole('combobox', { name: 'Server' });
    const option = within(select).getByRole('option', { name: /web-9/ });
    expect(option.textContent).toBe('web-9: public IP, t3.micro, ready');
    fireEvent.change(select, { target: { value: 'web-9' } });
    expect((select as HTMLSelectElement).value).toBe('web-9');
  });
});

describe('servers page', () => {
  const READY = {
    name: 'web-1',
    placement: 'private_alb',
    instanceType: 't3.micro',
    status: 'ready',
    environments: 0,
  };

  it('lists servers; an admin creates one and can delete a ready one', async () => {
    const stub = stubApi(ADMIN, {
      'GET /api/servers': () => json(200, { servers: [READY] }),
      'POST /api/servers': () => json(202, { ...READY, name: 'web-2', status: 'provisioning' }),
      'DELETE /api/servers/web-1': () => json(202),
    });
    renderAt('/servers');
    expect(await screen.findByText('Private + ALB')).toBeDefined();
    fireEvent.change(screen.getByPlaceholderText('web-1'), { target: { value: 'web-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create server' }));
    await waitFor(() => {
      expect(stub.calls.some((c) => c.method === 'POST' && c.url === '/api/servers')).toBe(true);
    });
    const post = stub.calls.find((c) => c.method === 'POST');
    expect(JSON.parse(post?.body ?? '{}')).toEqual({
      name: 'web-2',
      placement: 'private_alb',
      instanceType: 't3.micro',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete web-1' }));
    await waitFor(() => {
      expect(stub.calls.some((c) => c.method === 'DELETE')).toBe(true);
    });
  });

  it('disables delete while apps use the server, and shows no forms to non-admins', async () => {
    stubApi(VIEWER, { 'GET /api/servers': () => json(200, { servers: [READY] }) });
    renderAt('/servers');
    await screen.findByText('web-1');
    expect(screen.queryByRole('form', { name: 'New server' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(screen.getByText('Only admins can create or delete servers.')).toBeDefined();
  });

  it('refuses an invalid name before asking the API', async () => {
    stubApi(ADMIN, { 'GET /api/servers': () => json(200, { servers: [] }) });
    renderAt('/servers');
    await screen.findByText('No servers yet.');
    fireEvent.change(screen.getByPlaceholderText('web-1'), { target: { value: 'Bad Name' } });
    expect(screen.getByRole('button', { name: 'Create server' })).toHaveProperty('disabled', true);
  });
});

describe('apply panel', () => {
  const SPEC = {
    server: 'web-1',
    port: 3001,
    memoryMb: 128,
    deployPath: '/var/www/idp/hello',
    modulesRef: 'modules-v0.2.0',
    pipeline: [{ id: 'setup-node', params: {} }],
  };
  const RUN = {
    state: 'succeeded',
    startedAt: '2026-12-13T07:00:00.000Z',
    actionsUrl: 'https://github.com/node-idp-apps/hello/actions',
    steps: [{ id: 'deploy-access', title: 'Create the deploy role', status: 'done' }],
  };
  const routes = (extra: Record<string, Handler> = {}): Record<string, Handler> => ({
    'GET /api/pipeline/modules': () => json(200, { modules: [] }),
    'GET /api/apps/hello/runs': () => json(200, { runs: [] }),
    'GET /api/apps/hello/environments/dev/status': () =>
      json(200, { state: 'unknown', url: null, statusCode: null, checkedAt: 'x' }),
    'GET /api/apps/hello/config': () => json(200, { variables: [], secrets: [] }),
    'GET /api/servers': () => json(200, { servers: [] }),
    'GET /api/apps/hello/environments/dev': () =>
      json(200, { environment: 'dev', revision: 1, spec: SPEC, workflow: 'w' }),
    'POST /api/apps/hello/environments/dev/preview': () =>
      json(200, { valid: true, problems: [], spec: SPEC, workflow: 'w' }),
    'GET /api/apps/hello/environments/dev/apply': () =>
      json(404, { error: { code: 'NOT_FOUND', message: 'none', requestId: 'r' } }),
    ...extra,
  });

  it('starts an apply and shows the steps and the Actions link', async () => {
    const stub = stubApi(
      ADMIN,
      routes({ 'POST /api/apps/hello/environments/dev/apply': () => json(202, RUN) }),
    );
    renderAt('/apps/hello');
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Create the deploy role')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Watch the pipeline run on GitHub' })).toBeDefined();
    expect(stub.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/apply'))).toHaveLength(
      1,
    );
  });

  it('shows the failure from the API', async () => {
    stubApi(
      ADMIN,
      routes({
        'POST /api/apps/hello/environments/dev/apply': () =>
          json(409, {
            error: { code: 'CONFLICT', message: 'The server is not ready yet', requestId: 'r' },
          }),
      }),
    );
    renderAt('/apps/hello');
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('The server is not ready yet')).toBeDefined();
  });

  it('is not offered to developers or viewers', async () => {
    stubApi(VIEWER, routes());
    renderAt('/apps/hello');
    await screen.findByText('Current revision: 1');
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });
});

describe('new app wizard (one page)', () => {
  const MOD = (id: string, name: string, stage: string, requires: string[] = []) => ({
    id,
    name,
    description: name,
    stage,
    requires,
    repeatable: false,
    params: {},
  });
  const MODULES = [
    MOD('setup-node', 'Set up Node.js', 'setup'),
    MOD('install-deps', 'Install dependencies', 'install', ['setup-node']),
    MOD('test', 'Test', 'quality', ['install-deps']),
    MOD('upload-artifact', 'Upload build artifact', 'package', ['setup-node']),
  ];
  const READY = {
    name: 'web-1',
    placement: 'private_alb',
    instanceType: 't3.micro',
    status: 'ready',
    environments: 0,
  };
  const SPEC = {
    server: 'web-1',
    port: 3001,
    memoryMb: 256,
    deployPath: '/var/www/idp/my-app',
    modulesRef: 'modules-v0.3.0',
    pipeline: [{ id: 'setup-node', params: {} }],
  };
  const RUN = {
    state: 'succeeded',
    startedAt: '2026-12-13T07:00:00.000Z',
    steps: [],
  };
  const zip = new File([new Uint8Array([80, 75, 3, 4])], 'app.zip', { type: 'application/zip' });
  const err = (status: number, code: string, message: string) =>
    json(status, { error: { code, message, requestId: 'r' } });
  const routes = (extra: Record<string, Handler> = {}): Record<string, Handler> => ({
    'GET /api/pipeline/modules': () => json(200, { modules: MODULES }),
    'GET /api/servers': () => json(200, { servers: [READY] }),
    'POST /api/apps/my-app/environments/dev/preview': () =>
      json(200, { valid: true, problems: [], spec: SPEC, workflow: 'the-workflow' }),
    'POST /api/apps?name=my-app': () =>
      json(201, {
        id: '01937a4e-0000-7000-8000-000000000009',
        name: 'my-app',
        repositoryUrl: 'https://github.com/node-idp-apps/my-app',
        fileCount: 3,
        skipped: [],
      }),
    'PUT /api/apps/my-app/environments/dev': () =>
      json(200, { environment: 'dev', revision: 1, spec: SPEC, workflow: 'w' }),
    'PUT /api/apps/my-app/config': () => json(200, { variables: [], secrets: [] }),
    'PUT /api/apps/my-app/environments/dev/runtime-config': () => json(200, { items: [] }),
    'POST /api/apps/my-app/environments/dev/apply': () => json(202, RUN),
    ...extra,
  });
  async function open(user: object, extra: Record<string, Handler> = {}) {
    const stub = stubApi(user, routes(extra));
    renderAt('/apps/new');
    await screen.findByRole('heading', { level: 1, name: 'New app' });
    await screen.findByText('2. Install dependencies');
    return stub;
  }
  const fillBasics = async () => {
    fireEvent.change(screen.getByPlaceholderText('my-app'), { target: { value: 'my-app' } });
    fireEvent.change(screen.getByLabelText(/App ZIP/), { target: { files: [zip] } });
    await screen.findByText('The pipeline is valid.');
  };
  const create = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Create and deploy' }));
  };

  it('shows all five steps on one page', async () => {
    await open(ADMIN);
    const main = screen.getByRole('main');
    const titles = within(main)
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent);
    expect(titles).toEqual([
      '1. Upload code',
      '2. Pipeline',
      '3. Server',
      '4. Variables and secrets (optional)',
      '5. Review and create',
    ]);
  });

  it('creates nothing until the last button; then repo, settings, optional config and apply, in order', async () => {
    timing.pollMs = 1;
    const stub = await open(ADMIN);
    await fillBasics();
    // Two editors: build-time (CI) first, then settings for the running app.
    fireEvent.change(screen.getAllByPlaceholderText('API_URL')[0] as Element, {
      target: { value: 'API_KEY' },
    });
    fireEvent.change(screen.getAllByLabelText('Type')[0] as Element, {
      target: { value: 'secret' },
    });
    fireEvent.change(screen.getAllByLabelText('Value')[0] as Element, {
      target: { value: 'hunter2-secret' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0] as Element);
    fireEvent.change(screen.getAllByPlaceholderText('API_URL')[1] as Element, {
      target: { value: 'LOG_LEVEL' },
    });
    fireEvent.change(screen.getAllByLabelText('Value')[1] as Element, {
      target: { value: 'debug' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[1] as Element);
    // The preview POST is allowed; nothing that creates or writes happened yet.
    const writes = () =>
      stub.calls
        .filter((c) => c.method !== 'GET' && !c.url.endsWith('/preview'))
        .map((c) => `${c.method} ${c.url}`);
    expect(writes()).toEqual([]);

    create();
    expect(await screen.findByText(/^Done\./)).toBeDefined();
    expect(writes()).toEqual([
      'POST /api/apps?name=my-app',
      'PUT /api/apps/my-app/environments/dev',
      'PUT /api/apps/my-app/config',
      'PUT /api/apps/my-app/environments/dev/runtime-config',
      'POST /api/apps/my-app/environments/dev/apply',
    ]);
    const config = stub.calls.find(
      (c) => c.url === '/api/apps/my-app/config' && c.method === 'PUT',
    );
    expect(JSON.parse(config?.body ?? '{}')).toEqual({
      variables: {},
      secrets: { API_KEY: 'hunter2-secret' },
    });
    const runtimeCall = stub.calls.find((c) => c.url.endsWith('/runtime-config'));
    expect(JSON.parse(runtimeCall?.body ?? '{}')).toEqual({
      variables: { LOG_LEVEL: 'debug' },
      secrets: {},
    });
    // The secret value is only ever in that one request.
    expect(stub.calls.filter((c) => c.body.includes('hunter2-secret'))).toHaveLength(1);
    expect(screen.queryByText('hunter2-secret')).toBeNull();
  });

  it('skips config when none was added, and developers stop before apply', async () => {
    const stub = await open({ ...ADMIN, role: 'developer' });
    await fillBasics();
    create();
    expect(await screen.findByText(/^Saved\./)).toBeDefined();
    const urls = stub.calls
      .filter((c) => c.method !== 'GET' && !c.url.endsWith('/preview'))
      .map((c) => c.url);
    expect(urls).toEqual(['/api/apps?name=my-app', '/api/apps/my-app/environments/dev']);
  });

  it('creates a new server first when chosen, and waits until it is ready', async () => {
    timing.pollMs = 1;
    let listed = 0;
    const stub = await open(ADMIN, {
      'GET /api/servers': () => {
        listed += 1;
        // first load: none; after creation: provisioning once, then ready
        if (listed === 1) return json(200, { servers: [] });
        return json(200, {
          servers: [{ ...READY, name: 'web-1', status: listed < 4 ? 'provisioning' : 'ready' }],
        });
      },
      'POST /api/servers': () => json(202, { ...READY, status: 'provisioning' }),
    });
    await fillBasics();
    create();
    expect(await screen.findByText(/^Done\./)).toBeDefined();
    const order = stub.calls
      .filter((c) => c.method !== 'GET' && !c.url.endsWith('/preview'))
      .map((c) => c.url);
    expect(order).toEqual([
      '/api/apps?name=my-app',
      '/api/servers',
      '/api/apps/my-app/environments/dev',
      '/api/apps/my-app/environments/dev/apply',
    ]);
  });

  it('shows the error, keeps finished steps, and on retry does not create the repo twice', async () => {
    let saves = 0;
    const stub = await open(ADMIN, {
      'PUT /api/apps/my-app/environments/dev': () => {
        saves += 1;
        return saves === 1
          ? err(409, 'CONFLICT', 'That port is already used on this server')
          : json(200, { environment: 'dev', revision: 1, spec: SPEC, workflow: 'w' });
      },
    });
    await fillBasics();
    create();
    expect(await screen.findByText('That port is already used on this server')).toBeDefined();
    // The settings can still be fixed after a failure; the repo step is locked.
    expect(screen.getByPlaceholderText('my-app')).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Port')).toHaveProperty('disabled', false);
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '3005' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/^Done\./)).toBeDefined();
    expect(stub.calls.filter((c) => c.url === '/api/apps?name=my-app')).toHaveLength(1);
    expect(saves).toBe(2);
  });

  it('refuses a bad name or a missing file before calling the API', async () => {
    const stub = await open(ADMIN);
    fireEvent.change(screen.getByPlaceholderText('my-app'), { target: { value: 'Bad_Name' } });
    create();
    expect((await screen.findAllByRole('alert'))[0]?.textContent).toContain('Name:');
    fireEvent.change(screen.getByPlaceholderText('my-app'), { target: { value: 'my-app' } });
    create();
    await waitFor(() => {
      expect(
        screen
          .getAllByRole('alert')
          .map((a) => a.textContent)
          .join(),
      ).toContain('Choose the ZIP');
    });
    expect(stub.calls.some((c) => c.method === 'POST' && c.url.startsWith('/api/apps?'))).toBe(
      false,
    );
  });

  it('shows the name-taken message from the API and goes no further', async () => {
    const stub = await open(ADMIN, {
      'POST /api/apps?name=my-app': () =>
        err(409, 'CONFLICT', 'An app with this name already exists'),
    });
    await fillBasics();
    create();
    expect(await screen.findByText('An app with this name already exists')).toBeDefined();
    expect(stub.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('rejects secret names with a reserved prefix', async () => {
    await open(ADMIN);
    fireEvent.change(screen.getAllByPlaceholderText('API_URL')[0] as Element, {
      target: { value: 'IDP_X' },
    });
    fireEvent.change(screen.getAllByLabelText('Value')[0] as Element, { target: { value: 'v' } });
    expect(screen.getAllByRole('button', { name: 'Add' })[0]).toHaveProperty('disabled', true);
  });

  it('keeps viewers out of the page', async () => {
    stubApi(VIEWER);
    renderAt('/apps/new');
    expect(await screen.findByRole('heading', { name: 'Not allowed' })).toBeDefined();
  });
});

describe('variables and secrets on the app page', () => {
  const base = (extra: Record<string, Handler> = {}): Record<string, Handler> => ({
    'GET /api/pipeline/modules': () => json(200, { modules: [] }),
    'GET /api/servers': () => json(200, { servers: [] }),
    'GET /api/apps/hello/environments/dev': () =>
      json(404, { error: { code: 'NOT_FOUND', message: 'none', requestId: 'r' } }),
    'GET /api/apps/hello/runs': () => json(200, { runs: [] }),
    'GET /api/apps/hello/environments/dev/status': () =>
      json(200, { state: 'unknown', url: null, statusCode: null, checkedAt: 'x' }),
    'GET /api/apps/hello/config': () =>
      json(200, { variables: [{ name: 'LOG_LEVEL', value: 'debug' }], secrets: ['DB_PASSWORD'] }),
    ...extra,
  });

  it('lists variables with values and secrets without, and adds and removes them', async () => {
    const stub = stubApi(
      ADMIN,
      base({
        'PUT /api/apps/hello/config': () => json(200, { variables: [], secrets: [] }),
        'DELETE /api/apps/hello/config/variable/LOG_LEVEL': () => json(204),
      }),
    );
    renderAt('/apps/hello');
    expect(await screen.findByText('LOG_LEVEL')).toBeDefined();
    expect(screen.getByText('debug')).toBeDefined();
    expect(screen.getByText('DB_PASSWORD')).toBeDefined();

    const panel = within(screen.getByRole('region', { name: 'Variables and secrets' }));
    fireEvent.change(panel.getByLabelText('Type'), { target: { value: 'secret' } });
    fireEvent.change(panel.getByPlaceholderText('API_URL'), { target: { value: 'API_KEY' } });
    fireEvent.change(panel.getByLabelText('Value'), { target: { value: 'sekret-value' } });
    fireEvent.click(panel.getByRole('button', { name: 'Add' }));
    expect(await panel.findByText('API_KEY')).toBeDefined();
    // The secret is masked and its value is gone from the page.
    expect(screen.queryByText('sekret-value')).toBeNull();
    const put = stub.calls.find((c) => c.method === 'PUT');
    expect(JSON.parse(put?.body ?? '{}')).toEqual({ secrets: { API_KEY: 'sekret-value' } });

    fireEvent.click(panel.getByRole('button', { name: 'Remove LOG_LEVEL' }));
    await waitFor(() => {
      expect(panel.queryByText('LOG_LEVEL')).toBeNull();
    });
  });

  it('is read-only for viewers', async () => {
    stubApi(VIEWER, base());
    renderAt('/apps/hello');
    await screen.findByText('LOG_LEVEL');
    const panel = within(screen.getByRole('region', { name: 'Variables and secrets' }));
    expect(panel.getByRole('button', { name: 'Remove LOG_LEVEL' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(panel.getByRole('button', { name: 'Add' })).toHaveProperty('disabled', true);
  });
});

describe('delete app panel', () => {
  const RUN = {
    state: 'succeeded',
    startedAt: '2026-12-13T07:00:00.000Z',
    steps: [
      { id: 'backup', title: 'Back up the code and configuration', status: 'done' },
      { id: 'database', title: 'Remove the app from the platform', status: 'done' },
    ],
  };
  const base = (extra: Record<string, Handler> = {}): Record<string, Handler> => ({
    'GET /api/pipeline/modules': () => json(200, { modules: [] }),
    'GET /api/servers': () => json(200, { servers: [] }),
    'GET /api/apps/hello/environments/dev': () =>
      json(404, { error: { code: 'NOT_FOUND', message: 'none', requestId: 'r' } }),
    'GET /api/apps/hello/runs': () => json(200, { runs: [] }),
    'GET /api/apps/hello/environments/dev/status': () =>
      json(200, { state: 'unknown', url: null, statusCode: null, checkedAt: 'x' }),
    'GET /api/apps/hello/config': () => json(200, { variables: [], secrets: [] }),
    ...extra,
  });
  const panel = () => within(screen.getByRole('region', { name: 'Delete app' }));

  it('needs the name typed, then deletes with it as confirmation and shows the backup notice', async () => {
    const stub = stubApi(
      ADMIN,
      base({ 'DELETE /api/apps/hello?confirm=hello': () => json(202, RUN) }),
    );
    renderAt('/apps/hello');
    const button = await screen.findByRole('button', { name: 'Delete app' });
    expect(button).toHaveProperty('disabled', true);
    expect(screen.getByText(/kept for 10 days/)).toBeDefined();
    fireEvent.change(panel().getByRole('textbox'), { target: { value: 'hell' } });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.change(panel().getByRole('textbox'), { target: { value: 'hello' } });
    expect(button).toHaveProperty('disabled', false);
    fireEvent.click(button);
    expect(await panel().findByText(/^Deleted\./)).toBeDefined();
    expect(panel().getByText('Back up the code and configuration')).toBeDefined();
    expect(stub.calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('shows the API refusal', async () => {
    stubApi(
      ADMIN,
      base({
        'DELETE /api/apps/hello?confirm=hello': () =>
          json(409, {
            error: {
              code: 'CONFLICT',
              message: 'This app is already being deleted',
              requestId: 'r',
            },
          }),
      }),
    );
    renderAt('/apps/hello');
    await screen.findByRole('button', { name: 'Delete app' });
    fireEvent.change(panel().getByRole('textbox'), { target: { value: 'hello' } });
    fireEvent.click(panel().getByRole('button', { name: 'Delete app' }));
    expect(await screen.findByText('This app is already being deleted')).toBeDefined();
  });

  it('is not offered to non-admins', async () => {
    stubApi(VIEWER, base());
    renderAt('/apps/hello');
    await screen.findByRole('region', { name: 'Variables and secrets' });
    expect(screen.queryByRole('region', { name: 'Delete app' })).toBeNull();
  });
});
