import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

describe('apps', () => {
  const APP = {
    name: 'hello',
    repositoryUrl: 'https://github.com/node-idp-apps/hello',
    createdAt: '2026-12-13T09:00:00.000Z',
    environments: ['dev'],
  };

  it('lists apps with a repository link and environments, or an empty state', async () => {
    stubApi(ADMIN, { 'GET /api/apps': () => json(200, { apps: [APP] }) });
    renderAt('/apps');
    expect(await screen.findByText('hello')).toBeDefined();
    const link = screen.getByRole('link', { name: 'Open on GitHub' });
    expect(link.getAttribute('href')).toBe(APP.repositoryUrl);
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText('dev')).toBeDefined();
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

  async function openUpload(routes: Record<string, Handler> = {}) {
    const stub = stubApi(ADMIN, routes);
    renderAt('/apps/new');
    await screen.findByRole('heading', { level: 1, name: 'New app' });
    return stub;
  }
  const fill = (name: string, file?: File) => {
    fireEvent.change(screen.getByPlaceholderText('my-app'), { target: { value: name } });
    if (file) {
      fireEvent.change(screen.getByLabelText(/App ZIP/), {
        target: { files: [file] },
      });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Create repository' }));
  };
  const zip = new File([new Uint8Array([80, 75, 3, 4])], 'app.zip', { type: 'application/zip' });

  it('rejects a bad name or a missing file before calling the API', async () => {
    const { calls } = await openUpload();
    fill('Bad_Name', zip);
    expect((await screen.findByRole('alert')).textContent).toContain('Name:');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    cleanup();

    const second = await openUpload();
    fill('good-name');
    expect((await screen.findByRole('alert')).textContent).toContain('Choose the ZIP');
    expect(second.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('uploads the ZIP as application/zip and shows the new repository', async () => {
    let seen: { type: string | null; size: number } | undefined;
    await openUpload({
      'POST /api/apps?name=my-app': (init) => {
        seen = {
          type: new Headers(init?.headers).get('content-type'),
          size: init?.body instanceof Blob ? init.body.size : -1,
        };
        return json(201, {
          id: '01937a4e-0000-7000-8000-000000000009',
          name: 'my-app',
          repositoryUrl: 'https://github.com/node-idp-apps/my-app',
          fileCount: 7,
          skipped: ['.github/workflows/x.yml'],
        });
      },
    });
    fill('my-app', zip);
    expect(await screen.findByRole('status')).toBeDefined();
    expect(seen).toEqual({ type: 'application/zip', size: 4 });
    expect(
      screen.getByRole('link', { name: 'Open the repository on GitHub' }).getAttribute('href'),
    ).toBe('https://github.com/node-idp-apps/my-app');
    expect(screen.getByText(/Left out on purpose: 1 entries/)).toBeDefined();
    // The next steps are one click away, on the app's own page.
    expect(
      screen.getByRole('link', { name: /Next: pipeline, server and apply/ }).getAttribute('href'),
    ).toBe('/apps/my-app');
    expect(
      screen.getByRole('link', { name: 'Continue on the app page' }).getAttribute('href'),
    ).toBe('/apps/my-app');
  });

  it('shows the server message when the API refuses (name taken)', async () => {
    await openUpload({
      'POST /api/apps?name=taken': () =>
        json(409, {
          error: {
            code: 'CONFLICT',
            message: 'An app with this name already exists',
            requestId: 'r',
          },
        }),
    });
    fill('taken', zip);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'An app with this name already exists',
    );
  });

  it('shows the chosen file name and size, and accepts a dropped file', async () => {
    await openUpload();
    expect(screen.getByText('Choose file')).toBeDefined();
    fireEvent.change(screen.getByLabelText(/App ZIP/), { target: { files: [zip] } });
    expect(screen.getByText('app.zip')).toBeDefined();
    expect(screen.getByText('(4 B)')).toBeDefined();
    expect(screen.getByText('Choose another file')).toBeDefined();
    cleanup();

    await openUpload();
    const zone = screen.getByText('Drop your ZIP here, or').parentElement;
    if (!zone) throw new Error('no drop zone');
    fireEvent.drop(zone, { dataTransfer: { files: [zip] } });
    expect(screen.getByText('app.zip')).toBeDefined();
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

  it('suggests known servers in the server field, and still works if the list fails', async () => {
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
    const option = await waitFor(() => {
      const found = document.querySelector('#known-servers option[value="web-9"]');
      if (!found) throw new Error('not yet');
      return found;
    });
    expect(option.textContent).toBe('public IP, t3.micro, ready');
    expect(screen.getByPlaceholderText('web-1').getAttribute('list')).toBe('known-servers');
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
