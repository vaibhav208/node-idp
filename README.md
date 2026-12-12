# IDP: a self-service platform for Node.js apps on AWS EC2

Upload a Node.js app as a ZIP, arrange its CI/CD by drag and drop, choose a server, review the plan, and click **Apply**. The platform:
- creates a GitHub repo for the app;
- sets up keyless deploy access through GitHub OIDC;
- pushes a generated GitHub Actions workflow;
- deploys the app to EC2 with **PM2** behind **Nginx**, through **AWS Systems Manager** (no SSH).

> **Status: early rebuild (milestone M1.1).** The design, Mac setup scripts and monorepo foundation (tooling, config, logger, local Postgres, CI) exist so far. See [`PROJECT_STEPS.md`](PROJECT_STEPS.md) for the plan and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the design.

## Why

- **No Kubernetes:** plain EC2, PM2 and Nginx, which small teams can afford and understand.
- **No static keys in CI:** one IAM role per app environment, trusted only for a pinned reusable workflow.
- **No SSH:** every remote change is a versioned, parameter-validated SSM Document.
- **Everything in `.env`:** nothing account-, org- or region-specific is hardcoded, so you can run it in your own AWS account and GitHub org.

## What you need

- A Mac (Apple Silicon or Intel) with [Homebrew](https://brew.sh), or a Linux machine with the tools in `scripts/Brewfile`.
- An AWS account with an **IAM user** and access keys (never root keys).
- A GitHub organisation where you are an owner.

## Quick start (fills in as milestones land)

```bash
git clone https://github.com/<owner>/node-idp.git && cd node-idp
cp .env.example .env      # then edit .env: account ID, region, org, ...
bash scripts/setup-mac.sh       # macOS: tools via Homebrew, AWS CLI profile from .env
bash scripts/init-secrets.sh    # fills empty generated secrets in .env (never prints them)
bash scripts/verify-prereqs.sh  # checks tools, .env and AWS access (refuses root keys)
pnpm install && pnpm check      # format, lint, typecheck, unit tests, dependency rules
pnpm db:up                      # local Postgres 18 on 127.0.0.1 (Docker running)
pnpm db:migrate && pnpm test:db # apply migrations; database integration tests
pnpm start:api                  # API on 127.0.0.1:3000 (/healthz, /readyz)
# M0.3: cd terraform && terraform init && terraform plan && terraform apply
```

## Repository layout

| Path | Contents |
|---|---|
| `apps/` | `web`, `api`, `worker`, `tf-runner` |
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
