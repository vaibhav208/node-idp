# @idp/contracts

API contracts: Zod schemas and their types, shared by `apps/api` (request validation and response serialization) and `apps/web` (the only package web may import). **Pure:** no Node built-ins, no other `@idp` package.

| Export | Use |
|---|---|
| `errorResponse`, `errorCode`, `ERROR_CODES` | Body of every non-2xx response: `{ error: { code, message, requestId, issues? } }` |
| `healthResponse`, `readinessResponse` | `GET /healthz`, `GET /readyz` |
| apps, environments, servers, users, auth schemas | the matching routes in `apps/api` (`src/apps.ts`, `deploy.ts`, `auth.ts`) |
| pipeline preview/apply, status, rollback, logs, runtime config, pipeline runs | the operate and config routes |

Add a contract here before adding the route that uses it.
