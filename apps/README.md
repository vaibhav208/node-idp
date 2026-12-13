# apps/

Runnable processes of the modular monolith. Each app may import any package; `apps/web` may import only `@idp/contracts`.

| App | What it is |
|---|---|
| `web` | React UI: dashboard, apps, the New app wizard, app page (status, runs, logs, runtime settings, apply, delete), servers, users |
| `api` | Fastify API: auth, apps, pipeline preview, apply, servers, operate, deletion, rate limiting |
| `worker` | Outbox relay and pg-boss handlers (audit) |

Provisioning (Terraform) runs inside the API through `packages/providers/terraform`; there is no separate `tf-runner` process.
