# IDP for Node.js apps: architecture

**Version 0.4 (2026-12-12).** Rewritten from scratch because v0.3 was lost. Decisions D2, D15, D18, D19, D21, D22 and D23 keep their original numbers and content, as recorded in `CLAUDE.md`. The other D-numbers (§11) were **reconstructed** from the design summary in `CLAUDE.md`. Their numbering and wording may differ from v0.3, and they are marked *reconstructed* until reviewed.

---

## 1. Purpose and scope

A self-service **Internal Developer Platform** that takes a Node.js app from a ZIP upload to a running deployment on **AWS EC2**, with no hand-written CI code.

**In scope:** Node.js apps; EC2 hosts running **PM2** behind **Nginx**; remote execution through **AWS Systems Manager**; CI/CD in **GitHub Actions** with **OIDC**; infrastructure through **Terraform**.

**Out of scope:** Kubernetes/EKS, microservices, containers on the target servers, languages other than Node.js, and static AWS keys in CI.

The project is public and must be runnable by a stranger. Everything account-, org- or region-specific lives in `.env`.

## 2. Developer journey

1. **Upload** the app's code as a ZIP.
2. The platform creates a **new GitHub repo** in the org with the full codebase. It sets the repo-level OIDC subject template (D19).
3. **Build the pipeline** by dragging CI/CD modules (install, lint, test, build, package, deploy, ...). No code is written.
4. **Choose a server:** an existing node host, or a new one (Private + ALB, or Public IP; D2).
5. **Review:** the Terraform plan for new infrastructure, plus the generated workflow and config diff.
6. **Apply:** create the per-environment OIDC deploy role (`app-deploy-access` stack), push the generated workflow, and run the pipeline.
7. The **dashboard** shows status, deploy history, logs and metrics, and offers **rollback**.

## 3. Principles and constraints

- Use open-source, low-cost components; no managed services that need a monthly minimum unless chosen in `.env` (for example `NAT_MODE=gateway`).
- **No SSH.** All remote changes run through versioned IDP SSM Documents with validated parameters.
- **No long-lived credentials in CI.** GitHub OIDC → one role per app environment.
- **Least privilege by tags and paths.** Roles act only on `idp:role=node-host` instances and `/idp/apps/` roles, inside the permissions boundary `idp-apps-boundary`.
- **Secrets never printed or committed.** Config errors name the key, never the value.
- **Everything reproducible from `.env`** plus `terraform apply`.

## 4. System context

```
 Developer ──browser──▶ web (React) ──HTTP──▶ api (Fastify) ──▶ PostgreSQL
                                               │   ▲                ▲
                                     outbox ───┘   │                │
                                               worker (pg-boss) ────┤
                                                   │                │
                                               tf-runner ───────────┘
                                                   │ Terraform
   GitHub (App, repos, Actions) ◀──────────────────┤
                                                   ▼
   AWS: VPC · ALB · EC2 node hosts (PM2+Nginx) · SSM · S3 (state, artifacts) · IAM (OIDC)
```

- The platform is built and used **locally** first. Once it works end to end, it moves to **one EC2 host** in a private subnet behind the ALB (D26). Either way it runs with **Docker Compose**: `web`, `api`, `worker`, `tf-runner` and `postgres`. The `observability` profile adds Grafana, Loki, Alloy, Telegraf and InfluxDB 3 Core.
- GitHub Actions builds each app, uploads the tested artifact to the S3 artifacts bucket, and then deploys it through SSM (D18).

## 5. Modules and code layering

**Ports and adapters:** `@idp/domain` defines the interfaces (ports). `packages/providers/*` implement them.

```
apps/*            → any package          (apps/web → contracts only)
orchestrator      → domain, events, logger, telemetry
providers/*       → domain, config, logger, telemetry, renderers   (never another provider)
pipeline-engine   → domain, pipeline-catalog
pipeline-catalog  → domain, config, logger
renderers         → domain
db, queue, events → config, logger
telemetry         → config
domain            → contracts
contracts, config, logger, tooling → nothing
```

- `contracts`, `domain`, `renderers` and `pipeline-engine` are **pure**: no Node built-ins and no I/O.
- Packages export TypeScript source. Node runs it through type stripping, so there is no build step.
- dependency-cruiser enforces the layering (`pnpm deps:check`, part of `pnpm check`).

## 6. Data

PostgreSQL 18, **one schema per module**, IDs from `uuidv7()`.

| Schema | Tables |
|---|---|
| `identity` | users |
| `inventory` | aws_accounts, servers, catalog_options |
| `apps` | applications, repositories, environments, spec_revisions |
| `audit` | events (append-only) |
| `events` | outbox |

- Foreign keys only inside a module; cross-module references are plain ID columns.
- The database enforces these constraints:
  - unique `(server_id, port)`, `(server_id, deploy_path)` and `(domain)`;
  - CHECKs on the app name, the port (1024–65535), memory (> 0), the deploy path (`^/var/www/idp/[a-z0-9-]{3,40}$`) and 12-digit account IDs;
  - a trigger that rejects UPDATE, DELETE and TRUNCATE on `audit.events`.
- Prisma 7 manages migrations. Triggers and CHECKs are written by hand in migration SQL.

## 7. AWS infrastructure

**Root stack** (`terraform/`, one `terraform apply`, local state):

| Module | Creates |
|---|---|
| `state_backend` | S3 bucket for per-server state (native locking, `use_lockfile`) |
| `artifacts` | S3 bucket for build artifacts (D18) |
| `network` | VPC (`VPC_CIDR`), public + private subnets over `AZ_COUNT` AZs, S3 gateway endpoint (D21) |
| `nat_instance` / `nat_gateway` | Egress for private subnets according to `NAT_MODE` (D21) |
| `node_host` | Instance role and profile for node hosts (SSM core, read artifacts) |
| `platform_iam` | Operator role (SSM on `idp:role=node-host` only), `idp-apps-boundary` (D22) |
| `github_oidc` | GitHub OIDC identity provider |
| `ssm_documents` | Versioned IDP SSM Documents built from `scripts/ssm/*.sh` |
| budget | Monthly AWS budget with email alerts (D27) |

`state_backend` and `artifacts` both use `modules/s3_bucket` (versioned, SSE-S3, public access blocked, TLS-only policy). Everything carries the tags `idp:project`, `idp:managed-by=terraform` and `idp:stack`, and `scripts/teardown.sh` removes it all again (D27).

**Per-server and per-app stacks** (`terraform/per-server/`, S3 state `stacks/<stack>/<name>.tfstate`):

- `ec2-node-host`: one server, **Private + ALB** (default) or **Public IP**, no Elastic IP (D2). Tagged `idp:role=node-host` and `idp:server=<name>`.
- `app-deploy-access`: one IAM role per app environment for GitHub OIDC (D15, D19).
- The shared ALB (M0.4b; how apps are addressed is decided in D23).

## 8. Deploy flow

1. **CI (in the app repo):** the generated workflow runs the chosen modules, then calls the reusable `node-deploy.yml@modules-v*` in the platform repo.
2. **Authenticate:** the job requests a GitHub OIDC token and assumes the app environment's role. The trust policy pins the `sub` claim (D19):
   `repo:<org>@<org-id>/<repo>@<repo-id>:environment:<env>:job_workflow_ref:<platform-owner>/<platform-repo>/.github/workflows/node-deploy.yml@refs/tags/modules-v*`
3. **Upload:** the built and tested artifact goes to `s3://<artifacts>/<app>/<env>/<sha>.tgz` (D18).
4. **Deploy:** an SSM Document (`IDP-DeployRelease`) runs on the target host, chosen by the `idp:server` tag. It:
   - downloads the artifact into `releases/<sha>` and links `shared/` (env file, logs);
   - **pre-flights** the release on a temporary port (it must answer within 20 s); a failing release never replaces the live one;
   - switches the `current` symlink;
   - reloads PM2 and renders and reloads the Nginx config.
5. **Rollback:** switch `current` back to the previous release and reload PM2 (`IDP-Rollback`). The deploy also rolls back by itself if the app doesn't answer after the switch.

*Known limitation (M0.4b):* PM2 runs apps in fork mode, so a deploy or rollback drops requests for well under a second while the process restarts (measured: 1 of 25 requests at 5/s). Zero-downtime reloads need PM2 cluster mode or two instances behind the target group; planned with the pipeline engine.

Server layout: `/var/www/idp/<app>/{releases/<sha>, shared/, current → releases/<sha>}`.

## 9. Observability

- **Logs:** pino JSON → stdout → Grafana Alloy → Loki, with redaction, request and correlation IDs carried by AsyncLocalStorage.
- **Metrics:** OpenTelemetry → Telegraf → InfluxDB 3 Core (about 72 h queryable). Long-range history (deploys, durations, outcomes) comes from Postgres.
- **Dashboards:** Grafana, provisioned from `observability/grafana`.
- **Locally (M1.7a, verified):** apps write JSON lines to `.logs/<service>.log`; Alloy tails them into Loki (labels `service`, `level`). Telegraf receives OTLP/gRPC on 127.0.0.1:4317 and writes to InfluxDB 3 Core (auth on, admin token from `scripts/init-observability.sh`). Grafana has both as provisioned datasources. Start it with `pnpm obs:up` (D32). On the Phase 9 host the log source changes to the container/journal logs; the pipeline after Alloy stays the same.

## 10. Roadmap

| Milestone | Content | Status |
|---|---|---|
| A1, A2 | New AWS account (ap-south-1), GitHub org + platform repo | ✅ done (IAM-user MFA and budget alert pending) |
| **M0.1** | This document, repo scaffold, `.env.example`, ignore rules | ✅ delivered (licence: MIT), awaiting confirmation |
| M0.2 | Mac toolchain: `setup-mac.sh`, `verify-prereqs.sh`, `init-secrets.sh` | ✅ verified on the Mac, awaiting confirmation |
| M1.1 | Monorepo foundation: tooling, config, logger, Compose Postgres, CI | ✅ `pnpm check` green locally and in CI, awaiting confirmation |
| M1.2 | DB schema, migrations, DB tests | ✅ green locally and in CI, awaiting confirmation |
| M0.3 | Shared AWS infrastructure (root stack), `verify-platform.sh`, `teardown.sh`, budget (D27) | done 2026-12-12 (applied, verified, teardown proven) |
| M0.4a | Private server `web-1`, SSM Inspect and BootstrapHost | done 2026-12-12 |
| M0.4b | Shared ALB, deploy SSM Documents, hello-world, rollback | done 2026-12-12 |
| M0.4c | Public-IP variant, real OIDC deploy from a repo | done 2026-12-12 |
| M1.3 | Fastify API (/healthz, /readyz, request IDs, structured errors) and @idp/contracts | ✅ green locally and in CI, awaiting confirmation |
| M1.4 | Web shell: Vite + React + Tailwind, routing, layout, contract-validated API client, status dashboard | ✅ green locally and in CI, awaiting confirmation |
| M1.5 | GitHub OAuth sign-in, sessions, roles (D30) | done 2026-12-12 (real sign-in verified) |
| M1.6 | Worker: outbox relay, pg-boss queue with retries and dead letters, audit handler (D31) | done 2026-12-13 (verified live) |
| M1.7a | Observability stack: Grafana, Loki, Alloy, Telegraf, InfluxDB 3 Core (profile `observability`) | done 2026-12-13 (log and query paths verified) |
| M1.7b | Apps ship logs (`LOG_DIR`) and OTel metrics (`@idp/telemetry`: API request duration, worker outbox/event counters and gauges) | done 2026-12-13 (verified: log lines in Loki, all five metrics read back from InfluxDB over SQL) |
| M1.7c | Starter Grafana dashboard `IDP overview` (provisioned from files; API, worker, queue health and logs) | done 2026-12-13 (all 8 panel queries return data through Grafana) |
| M1.8 | Pipeline catalogue + engine | done 2026-12-13 (`modules-v0.2.0`; generated build job verified on GitHub; live deploy test waits for AWS) |
| Phase 2 | GitHub App: repo from ZIP, OIDC template | planned |
| Phase 3 | AWS integration: accounts, servers through tf-runner | API done 2026-12-13 (in-process runner, no separate tf-runner app yet) |
| Phase 4 | Deploy config (port, path, memory, env, secrets) | planned |
| Phase 5 | Drag-and-drop builder UI | planned |
| Phase 6 | Review and Apply | API and UI done 2026-12-13 |
| Phase 7 | Dashboard (status, history, rollback, logs, metrics) | planned |
| Phase 8 | Hardening | planned |
| Phase 9 | Host the IDP on EC2: one `t3.small` in a private subnet behind the ALB, instance role instead of keys (D26) | planned |

## 11. Decision log

Status values: **Accepted** (recorded in `CLAUDE.md`), **Reconstructed** (rebuilt on 2026-12-12 from the design summary, to be reviewed), **Open**.

| ID | Decision | Status |
|---|---|---|
| D1 | **Modular monolith** run with Docker Compose (`web`, `api`, `worker`, `tf-runner`, Postgres). No Kubernetes, EKS or microservices. | Reconstructed |
| D2 | **Server placement:** no Elastic IPs. Every new server offers **Private + ALB** (default; private subnet behind one shared ALB in public subnets) or **Public IP**. Servers are tagged `idp:role=node-host`, `idp:server=<name>`. | Accepted |
| D3 | **Remote execution only through versioned IDP SSM Documents** with `allowedPattern`-validated parameters. No SSH, never free-form `AWS-RunShellScript`. | Reconstructed |
| D4 | **Ports and adapters:** `@idp/domain` defines the ports; `packages/providers/*` implement them; providers never import each other. | Reconstructed |
| D5 | **PostgreSQL, one schema per module**, FKs only inside a module, `uuidv7()` IDs, invariants enforced in the DB. | Reconstructed |
| D6 | **Domain events through a transactional outbox**, processed by the worker on **pg-boss** (no separate broker). | Reconstructed |
| D7 | **Contract-first API:** Zod schemas in `@idp/contracts`, shared by api and web. | Reconstructed |
| D8 | **Terraform** for all AWS resources: one root stack for shared infrastructure plus per-server and per-app stacks run by the tf-runner. | Reconstructed |
| D9 | **Runtime:** Node.js under **PM2** behind **Nginx** on Amazon Linux EC2 hosts. | Reconstructed |
| D10 | **Release layout** `releases/<sha>`, `shared/`, `current` symlink; rollback = switch the symlink. | Reconstructed |
| D11 | **Logging:** pino JSON → stdout → Alloy → Loki, with redaction and correlation IDs. | Reconstructed |
| D12 | **Metrics:** OpenTelemetry → Telegraf → InfluxDB 3 Core (about 72 h); long-range history from Postgres. | Reconstructed |
| D13 | **All user-specific config in `.env`**; Terraform parses `.env` directly (no root tfvars); each process reads only the keys it needs. | Reconstructed |
| D14 | **TypeScript source, no build step** (Node type stripping); versions pinned (TS 6.0.3, Prisma 7.10.1, pnpm 12.22.0). | Reconstructed |
| D15 | **OIDC deploy access:** one IAM role **per app environment**, created during Apply by the `app-deploy-access` stack, path `/idp/apps/`, boundary `idp-apps-boundary`. | Accepted |
| D16 | **Pipeline modules** are composite actions (`action.yml`) plus metadata (`module.yaml`); the engine generates the app's workflow, which calls the reusable deploy workflow. | Reconstructed |
| D17 | **Release tags:** `platform-v*`, `modules-v*` (pipeline modules + reusable deploy workflow), `terraform-v*`. | Reconstructed |
| D18 | **Build in CI, deploy the tested artifact** through the S3 artifacts bucket; servers never build. | Accepted |
| D19 | **OIDC subject:** repo-level template (`use_default=false`; keys `repo`, `context`, `job_workflow_ref`) set on every repo the platform creates, because org templates are not inherited. Trust pins `repo:<org>@<org-id>/<repo>@<repo-id>:environment:<env>:job_workflow_ref:<platform-owner>/<platform-repo>/.github/workflows/node-deploy.yml@refs/tags/modules-v*`. *Verified 2026-12-12 with a real token from `node-idp-apps/hello-node`; a caller at `@refs/heads/main` and one using `environment:prod` were refused by STS.* | Accepted |
| D20 | **Terraform state:** the root uses local state (it creates the state bucket); per-server stacks use S3 with native locking (`use_lockfile`, Terraform ≥ 1.10). Moving root state to S3 later is optional. | Reconstructed |
| D21 | **Network:** VPC (`VPC_CIDR`, `AZ_COUNT` 2–3), public and private subnets, S3 gateway endpoint, NAT via `NAT_MODE` = `instance` (default, Amazon Linux 2023 + iptables), `gateway` or `none`. | Accepted |
| D22 | **Tag-scoped roles:** operator and CI roles may target only instances tagged `idp:role=node-host`. | Accepted |
| D23 | **App addressing and ingress (decided 2026-12-12 by the owner):** no domain for now. Apps are reached **by path on the shared ALB's DNS name**: `http://<alb-dns>/<app>/`. The ALB rule `/<app>` and `/<app>/*` forwards to the app's target group (the chosen server, port 80), and the server's Nginx file `default.d/idp-<app>.conf` proxies `/<app>/` to the app's PM2 port with the prefix stripped (`X-Forwarded-Prefix: /<app>` tells the app). Ingress is **open to anyone**: `INGRESS_CIDRS=0.0.0.0/0` on the ALB, HTTP only. Servers accept port 80 only from the ALB's security group. A domain with host-based routing and HTTPS (ACM) can be added later without changing servers. | Accepted |
| D24 | **Development machine is macOS (Apple Silicon)** with tools from Homebrew, replacing WSL2. Scripts must work with BSD and GNU tools. *(new, 2026-12-12)* | Accepted |
| D25 | **Platform repo** is `vaibhav208/node-idp`, owned by the user account rather than the org. `GITHUB_PLATFORM_REPO` holds `owner/name`, and the OIDC trust pins `job_workflow_ref:<platform-owner>/<platform-repo>/.github/workflows/node-deploy.yml@refs/tags/modules-v*`. App repos are still created in `GITHUB_ORG`. Renaming or moving the platform repo breaks every app deploy role until its trust is recreated. *(new, 2026-12-12)* | Accepted |
| D26 | **Where the IDP runs:** built and used **locally** (Docker Compose on the Mac) until it works end to end; while local it already creates real AWS servers and GitHub repos. Then (Phase 9) it runs as **one application on one EC2 host** in a **private subnet behind an ALB in the public subnets**. Size from `IDP_HOST_INSTANCE_TYPE`, default `t3.small` (2 GB + swap, Free Tier–eligible); `t3.micro` is too small for the stack and `t2` isn't Free Tier–eligible on new accounts. The host uses an IAM instance role (no keys on the server) and is tagged `idp:role=platform`, never `node-host`, so app deploys and operator commands can't target it. The observability profile stays off on this host unless it is resized. App servers are unchanged: each app goes on the server chosen in the IDP (D2). To decide in Phase 9: allowed ingress (your IP vs anyone), HTTPS and a domain (with D23), and a shared vs separate ALB. *(new, 2026-12-12)* | Accepted |
| D27 | **Cost guard and full teardown:** every AWS resource is created by Terraform and tagged `idp:project=<prefix>`. The root stack creates a monthly budget (`BUDGET_MONTHLY_USD`, alerts to `BUDGET_ALERT_EMAIL` at 80% actual and 100% forecast) and `plan` fails without the email unless the budget is turned off. Buckets use `force_destroy` from `FORCE_DESTROY_BUCKETS` (default `true`). `scripts/teardown.sh` destroys the root stack, refuses while per-server stacks still have state, and then reports anything still tagged or under IAM path `/idp/`. The NAT instance uses `cpu_credits = standard`, so burstable CPU can't bill extra. *(new, 2026-12-12)* | Accepted |
| D28 | **Same modules for every server and every app:** (1) *Terraform:* per-server and per-app stacks in `terraform/per-server/` are thin wrappers (provider, S3 backend, inputs) that only compose reusable modules from `terraform/modules/` (e.g. `ec2_node_host`, `alb_app_route`, `app_deploy_role`). Every server and app uses the same stack with a generated `<name>.tfvars.json`; nothing is copied per server or app, and a module change reaches all of them through a reviewed `terraform-v*` release. (2) *Pipelines:* every app's generated workflow is only a composition of catalog modules (`pipeline-modules/<id>`, composite actions with a `module.yaml` schema) plus one call to the shared reusable `node-deploy.yml@modules-v*`. Apps differ only in which modules are chosen and their parameters, never in pipeline code. *(new, 2026-12-12, owner's requirement)* | Accepted |
| D29 | **Server choice when adding an app (owner's flow):** the wizard's server step depends on what exists. **No servers yet:** the only option is *Create new server* (name, size, placement per D2). **One or more servers:** pick an existing server to **co-host** the app, or *Create new server*. Co-hosted apps share the host but nothing else: own PM2 process, own port (allocated by the platform; unique per server, DB-enforced), own `/var/www/idp/<app>` and own Nginx file `/etc/nginx/default.d/idp-<app>.conf` (a `location` in the default server, because apps are path-routed, D23), so adding or removing an app never edits another app's config (`nginx -t` before every reload; on failure the old file is restored). The picker shows only `ready` servers and, for each, whether the app fits: the sum of PM2 memory limits (`memory_mb`) plus a reserve for the OS and Nginx must stay within the instance RAM; a server that doesn't fit is shown but can't be chosen. Each server runs one Node.js major version; servers with a different major are greyed out with the reason. *Create new* runs the shared `ec2-node-host` stack (D28); *use existing* runs no server Terraform, only the app-level steps (deploy role, ALB route, Nginx file). A server can be deleted only when no app uses it (DB `RESTRICT`). *(new, 2026-12-12)* | Accepted |
| D30 | **Sign-in, sessions and roles:** users sign in with **GitHub OAuth** (an OAuth App, scope `read:org` only, PKCE S256, single-use signed `state` cookie) and must be **active members of `GITHUB_ORG`**; the platform reads the identity and membership, then **revokes the GitHub token at once** and keeps none. Sessions are random 32-byte cookie tokens; the database stores only their **HMAC-SHA256** (key derived from `SESSION_SECRET`, CHECK 32 bytes), with an expiry (`SESSION_TTL_HOURS`, default 8) and cascade delete with the user. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` + `__Host-` prefixed when `IDP_PUBLIC_URL` is https. State-changing requests must carry the web app's own `Origin` (CSRF). **Roles:** `viewer` < `developer` < `admin`; the first sign-in of an **org owner becomes admin, every other member viewer**; only admins change roles, never their own (so the last admin can't lock everyone out); roles are read from the database on each request, so changes apply to live sessions. Guards run in the API (`requireRole`), the UI only mirrors them. Audit events (`user.signed_in`, `user.sign_in_denied`, `user.signed_out`, `user.role_changed`) are written in the same transaction as the change. If the org restricts third-party apps and hasn't approved the OAuth app, GitHub answers 403 on the membership lookup and the user sees `org_restricted`; an org owner must approve the app under the org's Third-party access settings. The OAuth app's redirect URI is exactly `<IDP_PUBLIC_URL>/api/auth/github/callback` (no wildcard); Phase 9 adds the EC2 address as a second redirect URI. *(new, 2026-12-12)* | Accepted |
| D31 | **Outbox, relay and queue:** domain events are written to `events.outbox` in the same transaction as the change (`insertOutbox`, raw SQL so the **database clock** stamps `occurred_at`/`available_at`). Only types in `@idp/events`' catalogue (Zod payload each) are accepted. The worker's relay locks a batch with `FOR UPDATE SKIP LOCKED` (several workers are safe), publishes each event to the pg-boss queue `domain-events` with **job ID = event ID** (a re-send after a crash is ignored), and marks it published. A failed publish backs off 2, 4, 8 … s (max 5 min) and, after `OUTBOX_MAX_ATTEMPTS`, the event is parked; an event outside the catalogue is parked at once (`rejected: <reason>`, never payload values). Handlers retry 5 times with backoff, then the job lands in `domain-events-dead` (kept 30 days; redrive after fixing the cause). The worker logs a WARN once a minute while anything is parked or dead-lettered. Delivery is **at least once, order not guaranteed across retries**, so handlers are idempotent; the audit handler writes `audit.events` with the event's ID as its ID and skips duplicates. Security events (D30) bypass this and are audited in their own transaction. pg-boss keeps its own Postgres schema `pgboss`, which Prisma ignores. *(new, 2026-12-13)* | Accepted |
| D32 | **Observability stack is a local, opt-in Compose profile** (`pnpm obs:up`): Grafana 13.3.3, Loki 3.7.11 (7 days), Alloy v1.22.1, Telegraf 1.40.4, InfluxDB 3.12.3 Core. Image tags are pinned and chosen a few days to weeks old (same idea as the pnpm release-age gate). Everything is bound to 127.0.0.1. InfluxDB runs with auth on (only `/health` open); its admin token is generated once by the InfluxDB image (`scripts/init-observability.sh`), kept in `.env` and a git-ignored mode-600 file, and never printed. Alloy labels logs with `service` and `level` only (the rest stays in the JSON line, so label cardinality stays low). Metrics enter through Telegraf's OTLP/gRPC input, so apps depend only on OpenTelemetry, not on InfluxDB. Apps send metrics only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and a down collector never affects them (`@idp/telemetry`). Metric attributes are fixed words (route patterns, catalogue event types), never IDs or input. *(new, 2026-12-13)* | Accepted |
| D33 | **Deleting an app takes a backup first and keeps it for 10 days.** Order: backup, remove from servers (`IDP-RemoveApp`), destroy the app's route and deploy-role stacks, delete the GitHub repo, then forget the app in the database (last, so a failed run is retryable; if the backup fails nothing is touched). The backup is `code.tar.gz` (GitHub archive of the default branch; git history is not kept), `config.json` (environments, all pipeline revisions, repo variables, secret **names**) and `RESTORE.txt`, written to a separate S3 bucket `<prefix>-backups-<account>-<region>` under `<app>/<UTC timestamp>/`. S3 deletes it after `BACKUP_RETENTION_DAYS` (default 10; lifecycle rule, so it needs no job of ours). Secret values are never backed up: GitHub does not return them. Restore is manual for now. The API uploads through `scripts/backup-put.sh` and reaches servers through `scripts/ssm-run.sh` (fixed document names, validated arguments, minimal child environment), so AWS keys still never enter the API process. Admin only, the app name must be typed as confirmation. *(new, 2026-12-13)* | Accepted |
| D34 | **Runtime settings live in AWS Parameter Store, separate from build-time variables and secrets (D33's repo config is CI only).** Path `/<prefix>/apps/<app>/<env>/<NAME>`: plain values are `String`, secrets `SecureString` (AWS-managed key). The server's instance role may read only `/<prefix>/apps/*`. `IDP-DeployRelease` reads them with `get-parameters-by-path` and writes `shared/.env` (mode 600, owner `idp`); PM2 loads it with `--env-file-if-exists`. The writer picks a quote character the value does not contain, because Node's env parser does not unescape inside quotes (exit 3 if a value has all three). `PORT`, `NODE_ENV`, `PM2_*`, `LD_*`, `PATH` and similar names are refused. The API reaches Parameter Store only through `scripts/runtime-env.sh` (secret values on stdin / a mode-600 file, never in arguments; listing masks secrets), so it still has no AWS keys. Routes `GET/PUT/DELETE /apps/:name/environments/:env/runtime-config` (viewer reads, developer+ writes, audit records names only). Changes reach the server on the next deploy. Deleting an app removes its parameters and keeps their names and plain values (not secret values) in the backup; `teardown.sh` removes all parameters. *(new, 2026-12-13)* | Accepted |
| D35 | **Day-two operations go through the API with the same guardrails.** `GET .../status` does one GET (5 s timeout, no redirects) on the URL Apply stored (`apps.environments.url`): below 500 = up, else down, no URL = unknown. `POST .../rollback` (admin) runs the versioned `IDP-Rollback` document through `scripts/ssm-run.sh` with validated `AppName` and `ToSha` (`previous` or a hex release id); it is audited (`app.rolled_back` / `app.rollback_failed`) and refused while an apply, delete or another rollback runs on the app. Deploy history is GitHub Actions: `GET /apps/:name/runs` through the GitHub App. Apply and delete exclude each other. Logs: `GET .../logs?lines=` (developer+, because logs can hold anything the app prints) runs the read-only `IDP-AppLogs` document (tail of the PM2 out/error files, 10–500 lines) through `ssm-run.sh -r` (raw output), colour codes stripped, 200 KB cap. *(new, 2026-12-13)* | Accepted |
| D36 | **The IDP hosts itself on one EC2 instance, reached only through an SSM tunnel; one command builds everything and one removes it.** Decisions for the open points of D26: *access* = no public listener at all (no ALB rule, no domain, no HTTPS to manage): the UI is served by Nginx on `127.0.0.1:8080` of the host and `scripts/idp-open.sh` forwards it to your `IDP_PUBLIC_URL` port (default 5173), so the GitHub OAuth callback is unchanged; *ingress CIDRs* = none; *ALB* = the shared ALB stays for apps only. Add an ALB rule + domain + ACM later if a team needs a URL. The host is `t3.small` (`PLATFORM_INSTANCE_TYPE`) in a private subnet, tag `idp:role=platform`, instance role `idp-platform`: `AmazonSSMManagedInstanceCore` + `PowerUserAccess` + IAM limited to `/idp/` roles (app roles only with the permissions boundary) + `sts:AssumeRole` on the operator role. **This is broad on purpose (it is the control plane that creates servers); tightening it is future work.** Software is installed by the SSM document `IDP-PlatformSetup` (Docker + Compose, Terraform, Node 24, pnpm, all checksum-verified; the code is `git clone` of the public platform repo at `--ref`; Postgres and the monitoring stack run as Compose services; API and worker as systemd units; web built once and served by Nginx). Configuration never enters Terraform state: `scripts/platform-config.sh` copies your `.env` (minus AWS keys, with host overrides) and the GitHub App key into Parameter Store `/<prefix>/platform/{env,github-app}` (SecureString), the host reads them at setup. Non-secret facts about the shared stack travel as `/<prefix>/platform/root-outputs` and become `terraform/.outputs.json` on the host, which `scripts/lib/common.sh` (`tf_out`, `tf_applied`) prefers over local state; `AWS_AUTH_METHOD=role` makes `idp_aws_env` use the instance role. `bash scripts/idp-up.sh [--ref <tag|branch>]` = secrets, terraform apply, config push, wait for SSM, run PlatformSetup (idempotent: re-run it to update). `bash scripts/idp-down.sh` = destroy every per-server/app stack (routes and deploy roles first, servers last; the route's server name is read from its state, other inputs are placeholders because destroy uses state), then `teardown.sh --yes` (Parameter Store, `terraform destroy`, leftovers check); it asks for the account ID once. Everything on the host, including the platform database and monitoring data, goes with it. *(new, 2026-12-13)* | Accepted |

### Other open points

- Licence: **MIT** (chosen 2026-12-12).
- Optional: move the root Terraform state into S3.
