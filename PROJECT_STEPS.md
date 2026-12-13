> Historical build plan. To run the project, use [`STEPS.md`](STEPS.md).

# IDP for Node.js apps: steps to build the project from scratch

**Starting point (2026-12-12):** an empty folder on a Mac (`/Users/vaibhav/Developer/IDP`, macOS 27, Apple Silicon/arm64). Only `git` and `jq` are installed. We need a new AWS account, and the design stays the same as in `CLAUDE.md`.

**How to work:** do one milestone at a time. Run the checks and confirm each milestone before starting the next. Run commands from the repo root in the macOS Terminal unless a step says otherwise. Never commit `.env`, state files or tfvars.

---

## Stage A: Accounts and machine

### A1: New AWS account (manual, done by you in the browser)
1. Create the AWS account. Turn on **MFA for the root user**, then stop using the root user.
2. Wait for account verification to finish. Launching EC2 is blocked until it does. If you see "account is currently blocked", open a free *Account and billing* support case.
3. Set up a **budget alert** (for example $10/month) in Billing → Budgets.
4. Create an **IAM user** for the platform (for example `idp-admin`) with access keys. Never use root keys; `verify-prereqs.sh` will refuse them.
5. Choose the region `ap-south-1` and write down the 12-digit account ID. Keys go only into `.env`, never into chat or git.

### A2: GitHub (manual)
1. Create a GitHub org (Free plan) for the app repos the platform will create, with your user as owner. Done: `node-idp-apps` (`GITHUB_ORG`).
2. Create an empty public repo for the platform itself. Done: `vaibhav208/node-idp` (`GITHUB_PLATFORM_REPO`).

### A3 / M0.2: Mac toolchain
`scripts/setup-mac.sh` installs everything through Homebrew; `scripts/verify-prereqs.sh` checks it.

| Tool | Why |
|---|---|
| Homebrew | Package manager for everything below |
| fnm + Node 24 LTS | Runtime (Node ≥ 22.13) |
| pnpm 12.22.0 (via corepack) | Workspace package manager |
| Docker Desktop (default) or OrbStack (`--docker orbstack`) | Postgres and the monitoring stack in Compose |
| Terraform ≥ 1.10 (HashiCorp tap; homebrew-core stopped at 1.5) | AWS infrastructure |
| AWS CLI v2 + session-manager-plugin | SSM access with no SSH |
| gh | GitHub CLI |
| shellcheck, actionlint | Script and workflow linting |
| libpq (psql) | DB debugging |

**Done when:** `bash scripts/verify-prereqs.sh` passes, and `aws sts get-caller-identity` shows the IAM user, not root.

---

## Stage B: Repo and design

### M0.1: Architecture and repo scaffold
- Run `git init`, create the folder layout from `CLAUDE.md` (`apps/`, `packages/`, `pipeline-modules/`, `terraform/`, `deploy/compose/`, `observability/`, `scripts/`, `docs/`, `.github/workflows/`) and add a README in each folder.
- **Rewrite `docs/ARCHITECTURE.md`.** The old v0.3 is lost, so rebuild the decision log (D1–D23) from what `CLAUDE.md` records: D2 server placement, D15/D19 OIDC per app environment, D18 build in CI and deploy the artifact, D21 network/NAT and D22 tag-scoped roles. Mark the others as *to re-decide*.
- Add `.env.example` with every variable listed and no real values, and a `.gitignore` that covers `.env`, `*.tfstate*`, `*.tfvars.json` (except the examples), `node_modules` and `src/generated`.
- Add `.editorconfig`, `.nvmrc` / `.node-version`, and choose a licence (MIT is suggested).

**Done when:** the folder structure is committed, the first push goes to GitHub, and the README explains how a stranger would start.

### M1.1: Monorepo foundation
- Root `package.json` (`packageManager: pnpm@12.22.0`), `pnpm-workspace.yaml` (with `allowBuilds`), `turbo.json` (strict env mode).
- `packages/tooling`: shared tsconfig (TS 6.0.3, strict, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`), ESLint 10 flat config, Prettier 3, dependency-cruiser layering rules.
- `packages/config`: Zod env loading, `loadConfig`, `readEnvFile(path, predicate)`. Errors never print values.
- `packages/logger`: pino with redaction and AsyncLocalStorage context (`withLogContext`).
- `deploy/compose/compose.yaml` with `postgres:18-alpine` bound to 127.0.0.1.
- `.github/workflows/ci-platform.yml` running `pnpm check` on Node 24.

**Done when:** `pnpm install && pnpm check` is green locally and in CI.

### M1.2: Database schema
- `packages/db`: Prisma 7.10.1 (`prisma.config.ts`, the `prisma-client` generator, `@prisma/adapter-pg`).
- Schemas `identity`, `inventory`, `apps`, `audit`, `events`; `uuidv7()` IDs; foreign keys only inside a module.
- Unique constraints, CHECK constraints and the append-only trigger on `audit.events` (as listed in `CLAUDE.md`), written in migration SQL.
- DB integration tests in a throwaway database.

**Done when:** `pnpm db:up && pnpm db:migrate && pnpm db:check && pnpm test:db` all pass.

---

## Stage C: AWS foundation (needs A1 to be done)

### M0.3: Shared AWS infrastructure (one Terraform root)
- `terraform/config.tf` parses `../.env`, with preconditions and `allowed_account_ids`.
- Modules: `state_backend`, `artifacts` (S3), `network` (VPC, public/private subnets, S3 gateway endpoint), `nat_instance` / `nat_gateway` (chosen by `NAT_MODE`), `node_host` (IAM instance profile), `platform_iam` (operator role, scoped to the tag `idp:role=node-host`), `github_oidc`, `ssm_documents` (built from `scripts/*.sh`), and the permissions boundary `idp-apps-boundary`.
- A monthly budget with email alerts, and `scripts/teardown.sh` to delete everything again (D27).
- `scripts/verify-platform.sh`: read-only checks, including IAM policy simulations of the guardrails.

```bash
cd terraform && terraform init && terraform validate && terraform plan && terraform apply
cd .. && bash scripts/verify-platform.sh
bash scripts/teardown.sh --plan      # deletion preview; full teardown: bash scripts/teardown.sh
```
**Done when:** the plan shows only creates, the apply succeeds, the verify script passes, and a teardown followed by a fresh apply both work.

### M0.4a: First private server `web-1`
- Per-server stack `terraform/per-server/ec2-node-host` (S3 state, `use_lockfile`), plus `scripts/tf.sh` and `scripts/ssm-run.sh`.
- SSM Documents `IDP-Inspect` and `IDP-BootstrapHost` (Node, PM2, Nginx, `/var/www/idp` layout).

**Done when:** `web-1` shows in SSM as Online and the bootstrap has run cleanly.

### Decide D23 (before M0.4b)
- **Addressing:** path-based routing on the ALB DNS name (`/app-name/`), or buy a domain and use host-based routing.
- **Ingress:** only your IP, or `0.0.0.0/0`.

### M0.4b: Shared ALB, deploy and rollback
- One shared ALB in the public subnets, with a target group and listener rule for each app.
- Deploy SSM Documents with `allowedPattern`-validated parameters: artifact from S3 → `releases/<sha>` → `shared/` → `current` symlink → PM2 reload → Nginx config.
- Deploy a hello-world app and test rollback by switching the symlink.

### M0.4c: Public-IP server and real OIDC deploy test
- Add the public-IP variant (no Elastic IP).
- Set up a real repo in the org: OIDC template (`use_default=false`; keys `repo`, `context`, `job_workflow_ref`) → per-environment role through the `app-deploy-access` stack → run `node-deploy.yml@modules-v*` and check that the `sub` claim matches the trust policy.

---

## Stage D: Platform services

| Milestone | Deliverable |
|---|---|
| **M1.3** Fastify API | `/healthz`, `/readyz` (DB check), request IDs → `withLogContext`, structured errors, config via `@idp/config`, run with plain `node` on TS |
| **M1.4** React shell | Vite + React + TS + Tailwind, routing, layout, API client using only `@idp/contracts` |
| **M1.5** GitHub OAuth + RBAC | Login, sessions, `identity.users`, roles, guards, audit events for logins |
| **M1.6** Worker + audit | pg-boss, outbox relay, `audit.events`, retries and dead-letter handling |
| **M1.7** Observability | Compose profile `observability`: Grafana, Loki, Alloy, Telegraf, InfluxDB 3 Core, starter dashboards |
| **M1.8** Pipeline modules + engine | `module.yaml` + schema, catalogue loader, resolver, workflow generator, actionlint in tests, reusable `node-deploy.yml` tagged `modules-v*` |

## Stage E: Product phases 2–9

| Phase | Deliverable |
|---|---|
| 2 · GitHub App | Create a repo from the uploaded ZIP, push the code, set the repo OIDC template |
| 3 · AWS integration | Register accounts, list and create servers through tf-runner (Private + ALB or Public IP), tagging |
| 4 · Deploy config | Port, deploy path, memory, ALB path/domain, env vars and secrets stored as `spec_revisions` |
| 5 · Builder UI | Drag-and-drop pipeline builder, choose an existing or new server, live validation |
| 6 · Review + Apply | Review = TF plan + workflow diff; Apply = OIDC role → push workflow → run pipeline → track |
| 7 · Dashboard | Status, deploy history, rollback, logs (Loki), metrics |
| 8 · Hardening | Least-privilege review, rate limits, backups, root TF state in S3, security review |
| 9 · Host the IDP on EC2 (D26) | One `t3.small` (2 GB + swap) in a private subnet behind the ALB, running the Compose stack; IAM instance role (no keys), tag `idp:role=platform`; decide ingress CIDRs, HTTPS/domain and shared vs separate ALB; move the local Postgres data across |

## Stage F: Release
- A README that a stranger can follow on macOS (and Linux) using only `.env.example`.
- Check with `git grep` that no secrets, account IDs or org names are hardcoded.
- Tag `platform-v*`, `modules-v*` and `terraform-v*`, then write the Medium article.

---

## Checklist after every milestone
- [ ] `pnpm check` is green (once M1.1 exists)
- [ ] `shellcheck` passes on changed scripts; `terraform validate` / `plan` passes on changed Terraform
- [ ] `docs/ARCHITECTURE.md` is updated (D-numbers in §11, roadmap in §10)
- [ ] The status table in `CLAUDE.md` is updated
- [ ] No secrets are committed; the commit is made after you confirm
