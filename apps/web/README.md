# @idp/web

React 19 + Vite 8 + TypeScript + Tailwind 4 UI. It talks to the API only through `@idp/contracts` (enforced by dependency-cruiser), and it may not import Node built-ins (`web-no-node-builtins`).

```bash
pnpm db:up && pnpm start:api    # the dashboard reads /healthz and /readyz
pnpm dev:web                    # http://127.0.0.1:5173
pnpm build                      # production bundle in apps/web/dist (also run in CI)
pnpm preview:web                # serve the built bundle on the same port
```

## Behaviour

- **API proxy:** the browser calls `/api/*`; Vite (dev and preview) forwards it to `http://API_HOST:API_PORT` with `/api` removed, so there is no CORS and no API address in the bundle. Vite reads only `API_*` and `WEB_*` keys from the repo `.env`.
- **Listens on** `127.0.0.1:WEB_PORT` (default 5173) with `strictPort`: a busy port is an error, not a silent switch.
- **API client** (`src/api/client.ts`): every response body is parsed with its contract schema. Failures become an `ApiError` with a `code`:
  - `NETWORK`: the API could not be reached;
  - `INVALID_RESPONSE`: the body doesn't match the contract;
  - the API's own error code (for example `NOT_FOUND`), with its `requestId`;
  - `HTTP_ERROR`: a non-2xx without a valid error body.
  - `/readyz` treats 503 as a valid answer (`not_ready`), not as an error.
- **Sign-in:** every page except `/login` needs a session (`RequireAuth`); the app asks `GET /auth/me` once. `/login` shows a fixed text per `?error=` code (never text from the URL). The sidebar shows who is signed in and a Sign out button. The **Users** page (admin only) lists users and changes roles; the API enforces the roles, the UI only mirrors them.
- **Dashboard** polls API and database status every 10 seconds and cancels requests when the page is left.

## Layout

| Path | Contents |
|---|---|
| `src/main.tsx` | `StrictMode` + `BrowserRouter` |
| `src/App.tsx` | Routes: `/`, `/apps`, `/apps/new`, `/apps/:name`, `/servers`, `/users`, `/login`, anything else → not found |
| `src/layout/Shell.tsx` | Sidebar navigation (filtered by role), account box and page frame |
| `src/auth/AuthContext.tsx` | `AuthProvider`, `RequireAuth`, `RequireRole`, `useUser` |
| `src/pages/` | One file per page. `NewAppPage` is the one-page wizard (code, pipeline, server, variables/secrets, runtime settings, review) with one **Create and deploy** button. `AppPage` has panels for status/rollback/logs, pipeline runs, config, runtime settings, apply and delete. `AppsPage` lists apps with their URL. `ServersPage` lists, creates and deletes servers |
| `src/api/client.ts` | Typed `getJson`, `getHealth`, `getReadiness` |
| `*.test.ts(x)` | Vitest + jsdom + Testing Library |

Roles only hide controls; the API enforces them.
