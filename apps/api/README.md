# @idp/api

Fastify 5 HTTP API, contract-first with Zod (`@idp/contracts`). Runs with plain `node` on the TypeScript source.

```bash
pnpm db:up && pnpm db:migrate   # Postgres must be up for /readyz
pnpm start:api                  # or: pnpm dev:api (restarts on file changes)
curl -i 127.0.0.1:3000/healthz
curl -i 127.0.0.1:3000/readyz
```

| Route | Response |
|---|---|
| `GET /healthz` | `200 {status:"ok", service, version, uptimeSeconds}`: the process is up |
| `GET /auth/github/login` | 302 to GitHub (state + PKCE in a signed, single-use cookie) |
| `GET /auth/github/callback` | checks state, signs in org members, sets the session cookie, 302 to the web app (`/login?error=<code>` on failure) |
| `GET /auth/me` / `POST /auth/logout` | current user (401 if signed out) / end the session |
| `GET /users`, `PATCH /users/:id` | admin only: list users, change a role (never your own) |
| `GET /readyz` | `200 {status:"ready", checks:{database:"ok"}}` or `503 not_ready` when `SELECT 1` fails or takes over 2 s |

## Behaviour

- **Config:** reads only `IDP_*`/`LOG_LEVEL`, `API_*` and `POSTGRES_*` from the repo `.env` (shell variables win). Invalid config logs every problem (never values) and exits 1. Listens on `API_HOST:API_PORT` (default `127.0.0.1:3000`).
- **Request IDs:** a well-formed incoming `X-Request-Id` (`[A-Za-z0-9._:-]{1,128}`) is reused, otherwise a UUID is generated. It is returned in `X-Request-Id` and added to every log line written during the request, including from code that only has the root logger (`withLogContext`).
- **Errors:** every non-2xx body is `{ error: { code, message, requestId, issues? } }` (`errorResponse` in contracts).
  - `VALIDATION_FAILED` (400) lists field paths and messages, never the rejected values.
  - Other 4xx responses use fixed messages, because Fastify's own messages can quote the request.
  - Unexpected errors return `INTERNAL` (500) and are logged with the stack.
  - Throw `HttpError(status, code, message)` for expected failures whose message the client may see.
- **Contracts are enforced on responses too:** a handler returning data that doesn't match its response schema produces a 500 instead of leaking it.
- **Shutdown:** SIGINT/SIGTERM close the server and the database pool.

## Layout

| File | Contents |
|---|---|
| `src/main.ts` | Config, logger, Prisma client, listen, signals |
| `src/app.ts` | `buildApp(options)`: Fastify instance without listening (tests use `app.inject`) |
| `src/errors.ts` | Error handler, 404 handler, `HttpError` |
| `src/zod.ts` | Zod validator/serializer compilers and type provider |
