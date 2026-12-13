# CLAUDE.md: IDP for Node.js apps

Context for Claude when working in this repository. Read this first, then `docs/ARCHITECTURE.md` (v0.4) for the full design and decision log (D1–D29; D-numbers marked *Reconstructed* still need the owner's review).

## What this is

A self-service **Internal Developer Platform (IDP)** that deploys Node.js apps to **AWS EC2** with **PM2** behind **Nginx**, driven through **AWS Systems Manager** (no SSH), with CI/CD in **GitHub Actions** using **OIDC** (no static keys in CI).

Developer journey: upload code (ZIP) → the platform creates a **new GitHub repo** for that app with the full codebase → the developer arranges CI/CD modules by **drag and drop** (no code written) → picks an **existing server or creates a new one** → Review (plan) → **Apply**. Apply sets up OIDC deploy access for the new repo automatically, pushes the generated workflow, and runs the pipeline.

The project is public on GitHub and will be written up on Medium, so **everything user-specific lives in `.env`** and the README must let a stranger run it.

## People and accounts

- Owner: Tapan. As of 2026-12-12 works on **macOS 27 (Apple Silicon, arm64)**, user `vaibhav`, repo at `/Users/vaibhav/Developer/IDP`. The earlier WSL2 repo is gone; the project is being **rebuilt from scratch** with the same design. Tools come from **Homebrew** (`scripts/setup-mac.sh`).
- GitHub user `vaibhav208`. Platform repo: **`vaibhav208/node-idp`** (https://github.com/vaibhav208/node-idp, under the user account, D25). App repos go in the org **`node-idp-apps`** (`GITHUB_ORG`, org ID 368165780, created 2026-12-12). All repos are public.
- AWS: a **brand-new account to be created** in **ap-south-1** (Mumbai), used with **IAM-user access keys in `.env`** (`AWS_AUTH_METHOD=keys`). Earlier accounts are abandoned; nothing of theirs is reused.

## Working rules (from the original brief; follow them)

1. Act as a senior platform engineer. Work **step by step, one milestone at a time**. Since 2026-12-12 the owner doesn't want approval prompts: verify each step yourself (checks, CI, real runs), fix what fails, then continue. Commit (no Claude attribution) and push yourself. Still ask before genuinely new costs or irreversible, out-of-plan actions.
2. Give **exact commands and file paths**, say which folder to run them in (repo root in the macOS Terminal unless stated), and explain **why** briefly.
3. Prefer **open-source and cost-effective** tools. **No Kubernetes, EKS or microservices.** Target only **Node.js on EC2 with PM2 and Nginx**.
4. **Variablise everything** in `.env`; nothing account-, org- or region-specific is hardcoded.
5. **Never commit or print secrets.** `.env`, state files and tfvars are git-ignored. Don't echo keys or passwords in scripts or logs. If the user pastes a secret or one-time code, tell them not to.
6. Test before handing over: run the checks (`pnpm check`, shellcheck, `terraform validate`/`plan`) and say plainly what was and wasn't verified.
7. **Modular, not per-app (D28):** server/app Terraform stacks are thin wrappers that compose shared modules from `terraform/modules/` with generated tfvars; app pipelines are compositions of `pipeline-modules/` plus the one reusable `node-deploy.yml`. Never copy Terraform or workflow code per server or per app.
8. Keep `docs/ARCHITECTURE.md` in sync when a decision changes (add or revise a D-number in §11 and update the roadmap in §10).

## Architecture in one screen

- **Where the IDP runs (D26):** locally first; later (Phase 9) one EC2 host (`t3.small`) in a private subnet behind the ALB, with an instance role and the tag `idp:role=platform`. Apps go on the servers chosen in the IDP.
- **Modular monolith**, run with Docker Compose: `web` (React + Vite + TS + Tailwind), `api` (Fastify + Zod), `worker` (pg-boss), `tf-runner` (Terraform jobs), PostgreSQL. Profile `observability`: Grafana, InfluxDB 3 Core, Telegraf, Loki, Grafana Alloy.
- **Ports and adapters:** `@idp/domain` defines the interfaces; `packages/providers/*` implement them (GitHub, AWS EC2/SSM/IAM, Terraform, Node/PM2, Nginx).
- **Domain events** through a transactional outbox; **one Postgres schema per module**; contract-first API (`@idp/contracts`).
- **Remote execution only through versioned SSM Documents** with `allowedPattern`-validated parameters; never free-form `AWS-RunShellScript`.
- **Build in CI, deploy the tested artifact** through the S3 artifacts bucket (D18). Release layout on servers: `releases/<sha>`, `shared/`, `current` symlink (rollback = switch the symlink).
- **OIDC deploy access (D15, D19):** one IAM role **per app environment**, created during Apply by the `app-deploy-access` stack, under path `/idp/apps/` with the permissions boundary `idp-apps-boundary`. Trust `sub` (observed with a real token):
  `repo:<org>@<org-id>/<repo>@<repo-id>:environment:<env>:job_workflow_ref:<platform-owner>/<platform-repo>/.github/workflows/node-deploy.yml@refs/tags/modules-v*`
  The platform sets the repo-level OIDC template (`use_default=false`, keys `repo`, `context`, `job_workflow_ref`) on every repo it creates; org templates are not inherited.
- **Server choice (D29):** no servers yet → create new only; otherwise pick an existing server (co-host: own PM2 process, port, folder and `default.d/idp-<app>.conf`, memory-fit check) or create new.
- **Server placement (D2):** no Elastic IPs. Every new server, including the first app's, offers **Private + ALB** (default: private subnet behind one shared ALB in the public subnets) or **Public IP**. Servers are tagged `idp:role=node-host` and `idp:server=<name>`; operator and CI roles may target only `idp:role=node-host` (D22).
- **Network (D21):** VPC (`VPC_CIDR`, `AZ_COUNT` 2–3), public and private subnets, S3 gateway endpoint, NAT via `NAT_MODE` = `instance` (default; Amazon Linux 2023 + iptables), `gateway` or `none`.
- **Logging:** pino JSON → stdout → Alloy → Loki, with redaction and correlation IDs. **Metrics:** OpenTelemetry → Telegraf → InfluxDB 3 Core (about 72 h of queries); long-range history comes from Postgres.
- **Release tags:** `platform-v*`, `modules-v*` (pipeline modules + reusable deploy workflow), `terraform-v*`. Claude creates and pushes tags (`git push origin <tag>`). First: `modules-v0.1.0` (M0.4c).

## Repository layout

Folders still holding only a placeholder README name the milestone that fills them. Filled so far: `packages/{tooling,config,logger,db,contracts,domain}`, `packages/providers/github` (OAuth only), `packages/{events,queue}`, `apps/api`, `apps/web`, `apps/worker`, `deploy/compose` (Postgres only), `.github/workflows/ci-platform.yml`, `scripts/` (M0.2–M0.4a), `terraform/` root, modules and `per-server/ec2-node-host` (M0.3, M0.4a).

```
apps/                web, api, worker, tf-runner                          (M1.3–M1.6, Phase 3)
packages/
  tooling/           shared tsconfig, ESLint, dependency-cruiser rules   (M1.1)
  config/            Zod env loading, readEnvFile                        (M1.1)
  logger/            pino + redaction + AsyncLocalStorage context        (M1.1)
  db/                Prisma 7 schema, migrations, client, DB tests       (M1.2)
  contracts domain events telemetry orchestrator pipeline-catalog
  pipeline-engine renderers queue providers/{github,aws,terraform,node-pm2,nginx}
pipeline-modules/    <id>/{action.yml, module.yaml}, schema/             (M1.8)
terraform/           root *.tf (one `terraform apply`), modules/, per-server/   (M0.3+)
deploy/compose/      compose.yaml                                        (M1.1)
observability/       grafana, influxdb, telegraf, loki, alloy            (M1.7)
scripts/             setup-mac, verify-*, init-secrets, tf.sh, ssm-run   (M0.2+)
docs/ARCHITECTURE.md                                                     ✅ v0.4
.github/workflows/   ci-platform.yml                                     (M1.1)
```

### Package layering (enforced by `pnpm deps:check`)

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

`contracts`, `domain`, `renderers` and `pipeline-engine` are **pure** (no Node built-ins). Import other packages only through their `index.ts`. Changing a layer means editing `ALLOW` in `packages/tooling/dependency-cruiser.cjs`.

## Tooling and versions (pinned on purpose)

- Node ≥ 22.13 (install Node 24 LTS via fnm on the Mac; CI uses 24). **pnpm 12.22.0** (`packageManager`), Turborepo 2.11.
- **TypeScript 6.0.3.** TypeScript 7 exists, but typescript-eslint supports only < 6.1. Don't upgrade until it does.
- ESLint 10 (flat config, type-aware), Prettier 3, Vitest 5, dependency-cruiser 18. All external versions live in the **pnpm catalog** in `pnpm-workspace.yaml` (packages use `"catalog:"`).
- **pnpm 12 holds back very new releases** (supply-chain age gate). Pin a version that is a few days old instead of adding `minimumReleaseAgeExclude` (that is why ESLint is 10.16.0, not 10.17.0). Adding an exception weakens a supply-chain control: it is **the owner's decision**, never Claude's. For a security release, prefer waiting the ~1 day the gate needs (as with fastify 5.12.9, a security fix, installed once it was a day old).
- **Prisma 7.10.1** (stable). npm's `latest` tag points at an 8.0 RC; don't use it. Prisma 7 specifics: `prisma.config.ts`, generator `prisma-client` with `output = ../src/generated/prisma` (git-ignored), `@prisma/adapter-pg` driver adapter, datasource URL in the config (not in the schema).
- Postgres **18** (`postgres:18-alpine`); IDs are `uuidv7()`.
- Terraform ≥ 1.10 (S3 native locking), AWS provider via `.env`.

### Code conventions

- ESM everywhere. Internal packages export **TypeScript source** (`"exports": { ".": "./src/index.ts" }`); Node runs `.ts` directly through type stripping, so there is no build step.
- Relative imports use the **`.ts` extension**. `erasableSyntaxOnly` is on: no `enum`, no parameter properties, no namespaces.
- Strict TS with `noUncheckedIndexedAccess`; `consistent-type-imports`; no `console` (use `@idp/logger`).
- A package's `tsconfig.json` is just `{ "extends": "@idp/tooling/tsconfig/node.json", "include": ["src"] }`.
- Each package's runtime code may import only dependencies declared in **its own** `package.json`.
- Config sections are Zod schemas combined with `loadConfig({ app: appEnv, db: databaseEnv })`. Errors list every problem and never print values. Empty `.env` values count as unset.
- When a process reads `.env`, it reads **only the keys it needs** (`readEnvFile(path, isDatabaseKey)`), so AWS keys never reach Prisma or the apps.
- pnpm blocks dependency install scripts; allowed ones are listed under `allowBuilds` in `pnpm-workspace.yaml` (currently Prisma only).
- Turborepo strict env mode: tasks needing env vars must declare them (`passThroughEnv`).
- Markdown, `terraform/` and `docs/` are excluded from Prettier.

### Database rules (`packages/db`)

- Schemas: `identity` (users), `inventory` (aws_accounts, servers, catalog_options), `apps` (applications, repositories, environments, spec_revisions), `audit` (events), `events` (outbox).
- Foreign keys **only inside a module**; cross-module references are plain ID columns.
- The DB enforces: unique `(server_id, port)`, `(server_id, deploy_path)`, `(domain)`; append-only `audit.events` (trigger rejects UPDATE/DELETE/TRUNCATE); CHECKs on app name, port 1024–65535, memory > 0, deploy path `^/var/www/idp/[a-z0-9-]{3,40}$`, and 12-digit account IDs.
- The baseline migration is `20261212000000_init` (Prisma's generated SQL plus a hand-written section at the end with every CHECK and the audit trigger). New migrations: edit `schema.prisma`, then `pnpm db:migrate:dev --name <change>`. Triggers and CHECKs go in migration SQL (Prisma's diff ignores them).

## Commands (repo root, macOS Terminal)

```bash
# one-time setup
cp .env.example .env && nano .env
bash scripts/setup-mac.sh            # Homebrew tools; writes the AWS CLI profile from the keys
bash scripts/verify-prereqs.sh       # fails on root-user keys
bash scripts/init-secrets.sh         # fills empty secrets in .env (never overwrites, never prints)

# platform code
pnpm install
pnpm check                           # format, lint, typecheck, unit tests, dependency rules (= CI)
pnpm db:up | db:psql | db:down       # local Postgres (127.0.0.1 only)
pnpm db:migrate | db:status | db:check   # db:check exits 2 if the DB differs from schema.prisma
pnpm test:db                         # integration tests in a throwaway database
pnpm generate                        # Prisma client (runs automatically before lint/typecheck/test)
pnpm start:api && pnpm dev:web       # API on :3000, UI on http://127.0.0.1:5173 (/api proxied)
pnpm obs:init && pnpm obs:up         # optional: Grafana :3001, Loki, Alloy, Telegraf, InfluxDB 3 (obs:down stops)
pnpm start:worker                    # outbox relay + handlers; `pnpm worker:ping` queues a test event
pnpm build                           # web bundle (apps/web/dist), as in CI

# host the whole platform on EC2 (and remove it again)
bash scripts/idp-up.sh [--ref <tag>] | scripts/idp-open.sh [--grafana] | scripts/idp-down.sh [--plan]
pnpm db:backup                       # dump the platform DB (scripts/db-backup.sh list|restore)

# AWS shared infrastructure: one root, no folders to enter
cd terraform && terraform init && terraform plan && terraform apply

# per-server stacks (the platform's tf-runner does this later)
bash scripts/tf.sh plan  -s ec2-node-host -i web-1 -- -var-file=examples/private-t3-micro.tfvars.json
bash scripts/tf.sh apply -s ec2-node-host -i web-1

# run an IDP SSM Document on a server (operator role, by idp:server tag)
bash scripts/ssm-run.sh -s web-1 -d Inspect
sha=$(bash scripts/artifact-upload.sh -a hello -e dev -d examples/hello-node)
bash scripts/ssm-run.sh -s web-1 -d DeployRelease -p AppName=hello -p Env=dev -p Sha=$sha -p Port=3001 -p MemoryMb=128
bash scripts/ssm-run.sh -s web-1 -d Rollback -p AppName=hello -p ToSha=previous
bash scripts/verify-platform.sh      # read-only checks of IAM, buckets, guardrails
bash scripts/teardown.sh [--plan|--check]   # delete ALL root-stack AWS resources, then list leftovers (D27)
```

## Terraform notes

- `terraform/config.tf` parses `../.env` into locals (it handles CRLF, quotes, inline comments and `export`), and `terraform_data.config_check` preconditions validate it. There's no tfvars file for the root.
- With `keys` auth the provider reads the access key from `.env`. `allowed_account_ids = [AWS_ACCOUNT_ID]` protects against touching the wrong account.
- Root state is **local** (`terraform/terraform.tfstate`, git-ignored) because the root creates the state bucket. Per-server stacks use S3 state `stacks/<stack>/<name>.tfstate` with `use_lockfile = true`.
- Root modules: `state_backend` and `artifacts` (both `modules/s3_bucket`), `node_host`, `platform_iam`, `github_oidc`, `ssm_documents` (built from `scripts/*.sh` via `jsonencode`), `network`, `nat_instance` / `nat_gateway` (via `count` on `NAT_MODE`).
- `config.tf` reads `.env` as a sensitive value and unmarks only the keys in `local.public_keys` (each value separately: `nonsensitive()` on a map only removes the outer mark). Add new keys there. `-var env_file=...` plans against another file.
- Everything is tagged `idp:project=<prefix>` and must stay deletable: `scripts/teardown.sh` (D27). New billable resources need a teardown path and a cost note in `terraform/README.md`.
- **Never use module-level `depends_on`**: it defers data sources and can force replacements. Use resource-level `depends_on` through a `terraform_data` carrier (see `nat-instance`).
- On Free Plan accounts only Free Tier–eligible instance types work (t3.micro, t3.small, t4g.micro, t4g.small, c7i-flex.large, m7i-flex.large, ...). NAT instance default: `t4g.micro`.
- A create that hangs on "Still creating..." for an EC2 instance usually means AWS is retrying an error: check CloudTrail (`aws cloudtrail lookup-events --lookup-attributes AttributeKey=EventName,AttributeValue=RunInstances`). `InsufficientInstanceCapacity` = no capacity for that type in that AZ; for the NAT set `NAT_AZ_INDEX` to another AZ.
- `RunInstances` → "account is currently blocked" means **AWS account verification**, not a code problem: open an Account and billing support case (free).

## Status (reset 2026-12-12: rebuilding from scratch on macOS; check `git log` for anything newer)

The sections above describe the **target** design; no platform code exists yet. The full ordered plan is in `PROJECT_STEPS.md`. `docs/ARCHITECTURE.md` was rewritten as v0.4 in M0.1 (the old v0.3 is lost).

| Milestone | Status |
|---|---|
| A1 New AWS account (verification, MFA, budget, IAM user) | ✅ account active (EC2 answers since 2026-12-12), IAM user `vaibhav` (AdministratorAccess), keys in `.env`; still to do by the user: MFA on the IAM user, budget alert |
| A2 GitHub org + empty platform repo | ✅ org `node-idp-apps`, platform repo `vaibhav208/node-idp` |
| M0.1 Architecture doc + repo scaffold | ✅ delivered 2026-12-12 (commit 5e507cd, pushed to vaibhav208/node-idp); **user to review** ARCHITECTURE.md (Reconstructed D-numbers) and confirm |
| M0.2 Mac toolchain (`setup-mac.sh`, `verify-prereqs.sh`, `init-secrets.sh`, `scripts/Brewfile`, `scripts/lib/common.sh`) | ✅ 2026-12-12: `verify-prereqs.sh` passes on the Mac (all tools, `.env`, AWS identity, EC2, gh); shellcheck clean; user to confirm |
| M1.1 Monorepo foundation | ✅ 2026-12-12: `pnpm install && pnpm check` green (13 unit tests), layering rules proven with planted violations, `pnpm db:up` (Postgres 18.7, 127.0.0.1, `uuidv7()` works), actionlint + shellcheck clean; **CI green on GitHub** (run 48969210450, commit 6aff080); user to confirm |
| M1.2 DB schema | ✅ 2026-12-12: 10 tables in 5 schemas, CHECKs + append-only audit trigger, `db:migrate/status/check` (exit 2 on drift, proven), 36 DB tests + 3 unit tests green, **CI green on GitHub** (run 48970343922: jobs `check` and `db`, 36/36 DB tests on a Postgres 18 service); user to confirm |
| M0.3 Shared AWS infra | ✅ 2026-12-12: applied in account 925242452175 (49 resources; NAT is **t3.micro in ap-south-1b** because t4g.micro had no capacity in 1a or 1b), `verify-platform.sh` all green incl. IAM guardrail simulations, **teardown proven** (destroy of all 49 incl. a non-empty versioned bucket, `--check` clean, verified directly), re-applied, no drift; **CI green on GitHub** (run 48976193606: check, db, terraform); user to confirm |
| M0.4a First private server | ✅ 2026-12-12: module `ec2_node_host` + thin stack `per-server/ec2-node-host` (D28), `scripts/tf.sh`, `scripts/ssm-run.sh` (operator role), document `IDP-BootstrapHost`; `web-1` (t3.micro, private, ap-south-1a, `i-0556a20a6e29cdfab`) online in SSM through the NAT, bootstrap Success (Node 24.24.0 SHA-256 verified, PM2 7.1.4 as `idp`, Nginx 1.30.8, `/idp-health` ok, swap), re-run idempotent, injected parameter rejected by `allowedPattern`, no drift, teardown refuses while `web-1` exists; **not yet tested:** `tf.sh destroy` of a server; user to confirm |
| M0.4b Shared ALB, deploy, rollback | ✅ 2026-12-12: D23 decided (path-based, `0.0.0.0/0`); root module `alb` (`ALB_ENABLED`), stack `app-route` + module `alb_app_route`, documents `IDP-DeployRelease` (pre-flight, auto-rollback) and `IDP-Rollback`, `scripts/artifact-upload.sh`, `examples/hello-node`. Tested on `web-1` through `http://idp-alb-1690761139.ap-south-1.elb.amazonaws.com/hello/`: deploy v1, v2, rollback to previous, broken v3 rejected by pre-flight with **0 failed requests**; good deploy drops ~0.2 s (fork-mode restart, known limitation); no drift in root/web-1/hello; fixed a `tf.sh` bug (`-out=x.tfplan` skipped the inputs file); user to confirm |
| M0.4c Public-IP server, real OIDC deploy | ✅ 2026-12-12: module `app_deploy_role` + stack `app-deploy-access` (role `idp-deploy-hello-dev`), reusable `node-deploy.yml` released as **`modules-v0.1.0`**, `scripts/github-app-repo.sh`, app repo **`node-idp-apps/hello-node`** (ID 1493948181). Real run 48981947717: OIDC with no keys, observed `sub` = trust policy exactly, S3 upload, SSM deploy, pre-flight, live. Negative run 48982160571 (branch `trust-test`): `@refs/heads/main` and `environment:prod` both **refused** by STS. Public-IP server `pub-1` bootstrapped, `/idp-health` reachable from the internet, port 22 closed, then destroyed with `tf.sh destroy` (state cleanup added). CI pins shellcheck 0.12.0; user to confirm |
| M1.3 Fastify API (+ @idp/contracts) | ✅ 2026-12-12: /healthz, /readyz (DB check with timeout), request IDs in all logs, structured errors that never echo input, response contracts enforced; 15 API tests; smoke-tested with plain node (DB down → 503, SIGTERM clean, bad config → exit 1); **CI green on GitHub** (run 48971070739, incl. API smoke test on Linux); user to confirm |
| M1.4 React shell (`apps/web`) | ✅ 2026-12-12: Vite 8 + React 19 + Tailwind 4 + react-router; routes Dashboard/Apps/New app/Servers/404; `/api` proxy to the API; typed client that validates every body with `@idp/contracts`; dashboard shows API and DB status (verified live with DB up and down, screenshots); 16 tests (mutation-checked), react-hooks lint, rule `web-no-node-builtins` (proven with a planted import); `pnpm build` in CI; **CI green on GitHub** (run 49010059481); user to confirm |
| M1.5 GitHub OAuth + roles (D30) | ✅ 2026-12-12: `@idp/domain` port `IdentityProvider`, `@idp/provider-github` (PKCE, `read:org`, org membership, token revoked at once), `identity.sessions` (HMAC of the cookie token only), API `/auth/*` and `/users`, `requireRole`, Origin check, audit events, web sign-in, route guard, admin Users page; 138 unit + 53 DB tests, protections mutation-checked; **real sign-in verified** (user `vaibhav208` = admin, 1 session with a 32-byte hash, audit trail, no revocation warning); needed the org to approve the OAuth app (Third-party access); CI green (run 49012405589); user to confirm |
| M1.6 Worker (`apps/worker`, `@idp/events`, `@idp/queue`) | ✅ 2026-12-13: outbox relay (`SKIP LOCKED`, backoff, parking), pg-boss queue with retries and dead-letter queue, idempotent audit handler (D31); migration `outbox_relay`; 6 worker unit + 19 worker DB + 4 queue DB tests, all protections mutation-checked; **verified live** on the local DB (`pnpm worker:ping` → `audit.events`, clean SIGTERM); found and fixed a client/DB clock race; user to confirm |
| M1.7a Observability stack (profile `observability`, D32) | ✅ 2026-12-13: Grafana 13.3.3, Loki 3.7.11, Alloy v1.22.1, Telegraf 1.40.4, InfluxDB 3.12.3 Core; `pnpm obs:init` / `obs:up`; verified: a log line written to `.logs/` is found in Loki with `service`/`level` labels, InfluxDB refuses unauthenticated writes, a written point is read back over SQL **and through Grafana**, both datasources healthy; user to confirm |
| M1.7b Apps ship logs + OTel metrics | ✅ 2026-12-13: `LOG_DIR` writes `.logs/<service>.log` (Loki finds api and worker lines, no secrets in the files); `@idp/telemetry` (no-op without `OTEL_EXPORTER_OTLP_ENDPOINT`, never throws); API `http.server.request.duration`, worker `idp.outbox.events`, `idp.events.handled`, `idp.outbox.parked`, `idp.queue.dead_letters`; all read back from InfluxDB over SQL (through Grafana not re-checked); user to confirm |
| M1.7c Grafana dashboard | ✅ 2026-12-13: `IDP overview` provisioned from `observability/grafana/provisioning/dashboards` (folder IDP, read-only in the UI): parked/dead-letter stats, API requests and slowest request per route, events handled, relay results, warnings and all logs; all 8 panel queries verified through Grafana's query API with data; user to confirm |
| P2 GitHub App: repo from ZIP | ✅ 2026-12-13: `extractApp` (limits, path checks, zip-bomb guard, drops uploaded workflows), `RepositoryHost` port + GitHub App provider (JWT → installation token; repo, commit via git data API, OIDC template, environments, variables), `POST /apps` (developer+, Origin check, 409/502 mapping), `AppStore` + DB test; all tested against fakes with planted-bug checks. **Real GitHub run 2026-12-13** (App `node-idp-platform`, installation on all org repos): token, create repo, commit, OIDC template and environment verified, throwaway repo deleted; variables (create and update) verified after the owner added *Variables* and accepted it on the installation; every `RepositoryHost` call is now proven live. Still to try: `POST /apps` from the signed-in browser, and dropping the *Administration* permission |
| P4 Deploy config (spec revisions) | ✅ 2026-12-13: `PUT/GET /apps/:name/environments/:env` (developer / viewer): body = server, port 1024–65535, memory, module list; the engine validates and orders it, a numbered `spec_revisions` row and `app.spec_saved` audit event are written in one transaction, the response includes the workflow it produces (deploy path `/var/www/idp/<app>`, one environment per app per server). 409 for a taken port or an app already on that server (real DB constraints). 15 route tests + 7 DB tests, three planted bugs caught. Config: `GITHUB_PLATFORM_REPO`, `MODULES_REF`. **Server must exist in `inventory.servers`**, which needs Phase 3 (until then rows are inserted by hand or in tests) |
| P5a Upload UI | ✅ 2026-12-13: `GET /apps`, web Apps list (repo link, environments) and the New app upload form (name + ZIP → `POST /apps`, developer+ only, client-side checks, server messages shown); 34 web tests, planted bug caught. Pipeline builder (drag and drop), server choice, review and apply: later |
| P5b Pipeline builder | ✅ 2026-12-13: `/apps/:name` page: environment, server (typed for now), port, memory, drag-and-drop (or Add / up / down / Remove) module builder with per-module parameters, live no-save preview (`POST .../preview`, `GET /pipeline/modules`) showing problems or the workflow, Save as a numbered revision, saved config reloaded; viewers read-only. 46 web tests incl. builder component tests, planted bugs caught (one escaped at first because the test didn't wait for the preview; fixed). Server dropdown and Apply wait for Phase 3 |
| M1.8 Pipeline modules + engine (steps 1–3) | ✅ 2026-12-13: six modules (`pipeline-modules/`), `@idp/pipeline-catalog` (strict schema + loader), `@idp/pipeline-engine` (resolver + workflow generator), generated sample workflow locked by a golden test, actionlint in tests and CI; released as **`modules-v0.2.0`**; **real GitHub run** of the generated build job (run 49071408693, all four module steps green). **Not yet tested:** a full deploy with `modules-v0.2.0` (AWS was destroyed by the owner on 2026-12-13; recreate with `terraform apply` only when needed, ~$40/month). Remaining: wire the engine into the API/UI (Phase 2) |
| P3 Servers (tf-runner in the API) | ✅ 2026-12-13: port `InfrastructureRunner`, `@idp/provider-terraform` (runs `scripts/tf.sh`, strict per-stack inputs, minimal child env), `POST/DELETE /servers` (admin, 202, background provisioning, `failInterrupted` at start), then **automatic bootstrap** through `scripts/ssm-run.sh` (retries until the SSM agent is online; a failure marks the server `failed`). Real `web-1` created through the runner. **Web Servers page (list, create, delete, polling) done; not yet tried through the signed-in browser |
| P6 Apply | ✅ 2026-12-13: `POST /apps/:name/environments/:env/apply` (admin, 202) + `GET` progress (in memory): `app-deploy-access` stack, `app-route` stack (private+ALB only; priority `100 + creation rank`), GitHub environment and `IDP_*` variables, merge-commit of the generated workflow. 5 service + 3 route + 3 DB tests, planted bugs caught. **Real run:** app `live-hello` on `web-1`, pipeline run 49078723846 green (OIDC, S3, SSM deploy, `modules-v0.2.0`), `http://<alb>/live-hello/` answers 200. Web: Apply panel (admins, progress steps, link to the Actions run) on the app page; not yet tried through the signed-in browser |
| P7a One-page wizard, variables/secrets, more modules | ✅ 2026-12-13: `/apps/new` is one page (code, pipeline, server incl. creating a new one, optional variables and secrets, review) and one button runs repo → server (waits until ready) → save → config → apply, with progress and safe retry (finished steps are not repeated). Optional repo variables and secrets per app: `GET/PUT/DELETE /apps/:name/config` (developer+; names `A-Z0-9_`, `GITHUB_`/`IDP_` reserved), secrets sealed with libsodium to the repo's key and sent straight to GitHub (never stored, logged, audited or returned); Apply lists the names and the generated workflow gives the build job `env:` entries by name. They are for the **build job only** (CI), not the running app (runtime env is a later step). Six new modules `typecheck`, `format-check`, `audit`, `check-start-script`, `smoke-test`, `prune-dev-deps`, released as **`modules-v0.3.0`** (scripts run locally incl. failing cases; shellcheck clean). A nested-form bug (Add submitted the whole wizard) was caught by a test and fixed. **Real run:** all six new modules green on `live-hello` (run on `modules-v0.3.0`, deploy live). **Secrets against real GitHub: blocked** until the owner adds the *Secrets* (read and write) repository permission to the GitHub App and accepts it on the installation (like *Variables* before); until then Apply skips secrets with a warning and `GET/PUT /apps/:name/config` answers 502 for secrets |
| P7b Delete an app (D33) | ✅ 2026-12-13: `DELETE /apps/:name?confirm=<name>` (admin, 202) + `GET /apps/:name/deletion`; web *Delete app* panel on the app page (type the name). Steps, in this order: **backup** (code `.tar.gz` via the GitHub archive API + `config.json` with environments, every pipeline revision, repo variables and secret *names* + `RESTORE.txt`) to the new **`<prefix>-backups-…` bucket** by `scripts/backup-put.sh`, expiring after **`BACKUP_RETENTION_DAYS` (default 10)** by an S3 lifecycle rule (read back from AWS); SSM document **`IDP-RemoveApp`** on each ready server (PM2, Nginx route, `/var/www/idp/<app>`); Terraform destroy of `app-route` and each `app-deploy-access`; delete the GitHub repo; remove the DB rows + `app.deleted` audit event (last, so a failed run can be retried; a retry finishes when the repo is already gone). If the backup fails nothing is touched. Secret values are not in the backup (GitHub never returns them). `InfrastructureRunner.destroy` takes optional `vars`. 15 service/route/adapter + 2 DB + 3 web tests, 8 planted bugs caught. **Real run:** `live-hello` deleted (backup read back from S3, repo/role/stacks/PM2 gone, other app `temp` untouched, DB and audit checked). Not yet tried through the signed-in browser; no restore button (restore is manual, see `RESTORE.txt`) |
| P7d App URL in the apps list | ✅ 2026-12-13: `apps.environments.url` (migration `environment_url`) is set by Apply from the app-route stack (private+ALB; public-IP servers stay empty); `GET /apps` returns `url`, the Apps page has a clickable URL column. Tests incl. DB, planted bug caught |
| P7e Safety and visibility | ✅ 2026-12-13: Apply and delete refuse to run on the same app at once (409, both directions, tested); the app page has a server **dropdown** (not-ready servers disabled; typed field if none exist) and a **Pipeline runs** panel (`GET /apps/:name/runs` → GitHub Actions, polls while a run is going; `RepositoryHost.listRuns`); stale `mtapp` row removed. Tests with planted bugs; not tried through the signed-in browser |
| P7f Status + rollback (D35), runtime settings in the wizard | ✅ 2026-12-13: `GET .../status` (up/down/unknown), `POST .../rollback` (admin, audited, validated), web *Status* panel with a two-click rollback; the wizard has a second editor for runtime settings and a `runtime` step. API/web tests, planted bugs caught. **Live 2026-12-13 on `web-1`:** two releases deployed, `IDP-Rollback` switched back (`previous`), runtime settings (2) loaded into `.env` at deploy, the app-route URL answered 200 and matches the stored URL format. The API routes themselves were not driven through the signed-in browser |
| P8a Rate limits + platform DB backups | ✅ 2026-12-13: in-memory per-client limiter (`RATE_LIMIT_PER_MIN`, default 300, sign-in routes a fifth, probes exempt, 0 = off; 429 + `Retry-After`; 3 tests, planted bug caught); `scripts/db-backup.sh backup|list|restore` (`pnpm db:backup`; gzip dump in git-ignored `backups/db`, newest 14 kept, restore only into `<db>_restored`; **tried locally**: dump, restore showed the 2 apps, rotation) |
| P7g App logs | ✅ 2026-12-13: SSM document `IDP-AppLogs` (read-only; `scripts/ssm/app-logs.sh`, terraform validates), `ssm-run.sh -r` raw mode, `GET .../logs` (developer+), *Show logs* in the Status panel (rendered as text). Tests + shellcheck; **run live on `web-1`** (found and fixed the log path `shared/logs/{out,error}.log`) |
| P9 Host the IDP on EC2 (D36) | ✅ 2026-12-13: module `platform_host` (t3.small, private, no inbound), SSM document `IDP-PlatformSetup`, `scripts/idp-up.sh` / `idp-down.sh` / `idp-open.sh` / `platform-config.sh`. **Proven live, the whole cycle:** `idp-up` from nothing → API, worker, UI, Postgres and Grafana/Loki/Alloy/Telegraf/InfluxDB healthy on the host (log line found in Loki, Influx health 200, role identity `idp-platform`, `tf_out` works from `.outputs.json`), SSM tunnel serves UI and `/api/readyz`; `idp-down` with a real `web-1` + `app-route` stack destroyed routes then servers then 76 root resources, leftovers check clean; `idp-up` again from nothing, green. Bugs found live and fixed: InfluxDB token unreadable by its container on Linux (file now 0644 in a 0700 folder), noisy SSM output. **Not done:** driving a signed-in browser session against the hosted UI; app-deploy-access destroy placeholders are only tested by design (its stack has no data lookups), not live |
| P7c Runtime settings (D34) | ✅ 2026-12-13: Parameter Store per app environment, read by the server at deploy into `shared/.env` (see D34); `scripts/runtime-env.sh`, API `…/runtime-config` routes, web *Runtime settings* panel on the app page, removed on app delete and listed in the backup. Live on `web-1` before the owner destroyed AWS (quotes, backslash, `$HOME`, `#`, multi-line values arrive intact); API/web tests with planted bugs caught. Not yet in the wizard (set after creating the app); not re-verified since AWS was destroyed |
| Phases 7–9 | planned, see `PROJECT_STEPS.md` (Phase 9 = host the IDP on EC2, D26) |

### Open decisions

- (D23 decided: path-based `http://<alb-dns>/<app>/`, ingress `0.0.0.0/0`, HTTP only.).
- (Licence decided: MIT, `LICENSE`.)
- Optional: move the root Terraform state into S3 later.

### Next steps, in order

1. **Owner checks:** sign in, upload a ZIP, arrange a pipeline; confirm the milestones marked "user to confirm". Add MFA to the IAM user and a budget alert. **AWS is UP since 2026-12-13** (root stack, `web-1`, about $40/month): delete the remaining apps from the IDP (or `bash scripts/tf.sh destroy -s app-deploy-access -i <app>-<env>`, `-s app-route -i <app>`), then `-s ec2-node-host -i web-1`, then `bash scripts/teardown.sh`. The backups bucket is emptied by the teardown too.
2. **Next build steps:** a server dropdown in the builder; tracking the GitHub Actions run from the API; the stale `mtapp` DB row (its repo was deleted) can be removed.
3. Phase 7 dashboard (status, history, rollback, logs, metrics), Phase 8 hardening (try dropping the GitHub App's *Administration* permission, rate limits, backups, root TF state in S3), Phase 9 host the IDP on EC2.
4. Known follow-ups: `modules-v0.1.1`-style AssumeRole retry reduction, PM2 cluster mode, raise `BUDGET_MONTHLY_USD`, API returns 400 before 401 for PUT/POST with an invalid body and no session (validation runs before auth).


## Known gotchas

- A stale worker or API from an earlier run keeps consuming events: before a live check, list `ps -eo pid,command | grep "node src/main.ts"`.
- Never name a package script `ping` (or other pnpm built-ins): `pnpm ping` runs pnpm's own command. The worker's script is `emit-ping`.
- Outbox times must come from the **database** clock (`insertOutbox` uses raw SQL). Prisma's `@default(now())` is client-side, and the relay compares `available_at` with the DB's `now()`. `dbgenerated("CURRENT_TIMESTAMP")` can't be used: `prisma migrate diff` never sees it as equal to the DB default.
- pg-boss's `getQueueStats` is a 60 s cache; count dead letters from the jobs.
- GitHub OAuth App settings: copy only the value into **Redirect URI** (`<IDP_PUBLIC_URL>/api/auth/github/callback`), no notes after it. An org that restricts third-party apps must approve the app (org Settings → Third-party access), otherwise sign-in ends in `org_restricted`.
- macOS on arm64: prefer arm64 images/binaries; the NAT instance default `t4g.micro` is also arm64 (unrelated to the Mac). macOS ships BSD `sed`/`date`, so scripts must work with both BSD and GNU or use portable forms.
- Shell variables override `.env` values: an exported `AWS_ACCESS_KEY_ID` in the shell wins over the one in `.env`.
- Keep `.gitignore` exceptions in mind: `terraform/.gitignore` ignores `*.tfvars.json` except `per-server/*/examples/*.tfvars.json`.
- Turborepo prints a telemetry notice; opt out with `pnpm exec turbo telemetry disable` if wanted.
- Root db scripts call `pnpm -C packages/db <script>`: `pnpm --filter` turns every failure into exit 1, which would hide `db:check`'s exit 2.
- `ON DELETE RESTRICT` violations are SQLSTATE 23001 (`restrict_violation`), not 23503.
- CI pins shellcheck 0.12.0 (same as Homebrew on the Mac; checksum in `ci-platform.yml`). Update both together; the runner's own 0.9.0 reported checks (SC2015) that 0.12 doesn't.
- zsh doesn't word-split `$var` (no `set -- $s`): run multi-word loops in `bash -c` or write each command out.
- A saved `.tfplan` is invalid after `.terraform.lock.hcl` changes ("Inconsistent dependency lock file"): plan again.
- Never run `pm2` as root on a server (it starts a root daemon). Apps run under user `idp` (`pm2-idp.service`); use `runuser -u idp -- env HOME=/home/idp PM2_HOME=/home/idp/.pm2 pm2 ...`.
- The Prisma client in `packages/db/src/generated` is git-ignored. Turbo generates it before lint/typecheck/test; any other script that imports it must run `prisma generate` first (as `test:db` does). Simulate CI in a fresh clone running only that job's steps.
