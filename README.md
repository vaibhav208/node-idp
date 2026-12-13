# IDP: a self-service platform for Node.js apps on AWS EC2

Upload a Node.js app as a ZIP, arrange its CI/CD by drag and drop, choose a server, review the plan, and click **Apply**. The platform:
- creates a GitHub repo for the app;
- sets up keyless deploy access through GitHub OIDC;
- pushes a generated GitHub Actions workflow;
- deploys the app to EC2 with **PM2** behind **Nginx**, through **AWS Systems Manager** (no SSH).

> **Read the story:** [Building a Self-Service Deploy Platform for Node.js on EC2: A Platform Engineer's Notes](https://medium.com/@vaibhav.20555/building-a-self-service-deploy-platform-for-node-js-on-ec2-a-platform-engineers-notes-c76e19a03b14) (Medium).

> **Want to run it?** Follow [`STEPS.md`](STEPS.md): accounts, `.env`, one command to host it on AWS, first app, teardown, troubleshooting.

> **Status:** the platform works end to end on a real AWS account: upload a ZIP, build the pipeline, create a server, Apply, open the app from the Apps page, roll back, read logs, change runtime settings, delete the app (with a 10-day backup). The design and every decision are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md); build history in [`PROJECT_STEPS.md`](PROJECT_STEPS.md).

## Why

- **No Kubernetes:** plain EC2, PM2 and Nginx, which small teams can afford and understand.
- **No static keys in CI:** one IAM role per app environment, trusted only for a pinned reusable workflow.
- **No SSH:** every remote change is a versioned, parameter-validated SSM Document.
- **Everything in `.env`:** nothing account-, org- or region-specific is hardcoded, so you can run it in your own AWS account and GitHub org.

## How it fits together

| Part | What it does |
|---|---|
| **Web, API, worker, Postgres** | React UI, Fastify API, and a worker that relays outbox events to a queue and writes the audit trail |
| **GitHub OAuth** | Sign-in, limited to members of your GitHub org (roles: viewer, developer, admin) |
| **GitHub App** | Creates app repos, commits code, sets variables and secrets |
| **GitHub OIDC** | Keyless deploys: one IAM role per app environment, trusted only for one repo, environment and pinned workflow |
| **AWS Systems Manager** | Every server change is a versioned, parameter-validated document; no SSH, port 22 closed |
| **EC2 + PM2 + Nginx** | App servers in private subnets; releases in `releases/<sha>`, rollback = switch the `current` symlink |
| **NAT instance** | Private servers reach the internet through one small EC2 instance with `iptables` masquerading (about $3/month instead of $35+ for a NAT gateway). `NAT_MODE=instance\|gateway\|none` |
| **ALB** | One door: apps at `/<app>/`, and the platform UI, API and Grafana on `:8080`, limited to `PLATFORM_INGRESS_CIDRS` (plain HTTP) |
| **Monitoring** | Grafana (at `/grafana/`), Loki, Alloy, Telegraf, InfluxDB 3 |
| **Terraform** | One root for shared infrastructure; thin per-server and per-app stacks over shared modules |

## What you need

- A Mac (Apple Silicon or Intel) with [Homebrew](https://brew.sh), or a Linux machine with the tools in `scripts/Brewfile`; Docker running.
- An AWS account with an **IAM user** and access keys (never root keys). Running it costs roughly **$50/month** while the shared network (NAT instance, ALB) and one small server exist; `bash scripts/idp-down.sh` removes everything.
- A GitHub **organisation** where you are an owner (the platform creates one repo per app there).
- Two GitHub registrations, both described in [`docs/GITHUB_APP.md`](docs/GITHUB_APP.md): a **GitHub App** (creates repos, commits, variables, secrets) and an **OAuth App** (sign-in, restricted to org members).

## Quick start

```bash
git clone https://github.com/<owner>/node-idp.git && cd node-idp
cp .env.example .env            # then edit .env: AWS account and region, GitHub org, the OAuth and App values
bash scripts/setup-mac.sh       # macOS: tools via Homebrew, AWS CLI profile from .env
bash scripts/init-secrets.sh    # fills empty generated secrets in .env (never prints them)
bash scripts/verify-prereqs.sh  # checks tools, .env and AWS access (refuses root keys)
pnpm install && pnpm check      # format, lint, typecheck, unit tests, dependency rules
pnpm db:up && pnpm db:migrate   # local Postgres 18 on 127.0.0.1, then the schema

# Option A: host it on AWS with ONE command (infra, platform host, API, worker, UI, monitoring)
bash scripts/idp-up.sh         # prints the address (ALB, your IP only): UI at /, Grafana at /grafana/
                               # no public door? bash scripts/idp-open.sh [--grafana] (SSM tunnel)
bash scripts/idp-down.sh       # removes everything again (asks for the account ID once)

# Option B: run it on your machine
cd terraform && terraform init && terraform apply && cd ..   # shared infra only (set PLATFORM_HOST_ENABLED=false)
# Run the platform (three terminals), then open http://127.0.0.1:5173 and sign in with GitHub
pnpm start:api                  # API on 127.0.0.1:3000
pnpm dev:web                    # UI on 127.0.0.1:5173 (/api is proxied)
pnpm start:worker               # outbox relay and audit handlers
```

## Using it

1. **Apps → New app:** name, ZIP of your code, the pipeline (drag and drop modules), a server (an existing one or a new one), optional build variables/secrets and runtime settings. **Create and deploy** makes the repo, the server if needed, saves the settings and (admins) applies.
2. The **Apps** page lists every app with its URL once applied. The app page shows status, pipeline runs, logs, runtime settings, a rollback button and the delete panel.
3. Roles: org members start as `viewer`, org owners as `admin`; an admin promotes `developer`s on the Users page.

On the hosted platform Grafana is already running at `<address>/grafana/`. Locally, `pnpm obs:init && pnpm obs:up` starts Grafana (http://127.0.0.1:3001/grafana/), Loki, Alloy, Telegraf and InfluxDB (dashboard *IDP overview*). `pnpm db:backup` dumps the platform's own database (`scripts/db-backup.sh` can list and restore).

## Repository layout

| Path | Contents |
|---|---|
| `apps/` | `web` (React UI), `api` (Fastify), `worker` (outbox relay, queue) |
| `packages/` | Shared packages (config, logger, db, domain, providers, pipeline engine, ...) |
| `pipeline-modules/` | Drag-and-drop CI/CD modules (`action.yml` + `module.yaml`) |
| `terraform/` | Shared AWS infrastructure (one root) and per-server stacks |
| `deploy/compose/` | Docker Compose for the platform |
| `observability/` | Grafana, Loki, Alloy, Telegraf, InfluxDB config |
| `scripts/` | Setup, verification and SSM scripts |
| `docs/` | Architecture and decision log |

## Security

`.env`, Terraform state and tfvars are git-ignored. Never commit or share them. Report security issues privately through the repository's GitHub security advisories.

## Licence

[MIT](LICENSE).
