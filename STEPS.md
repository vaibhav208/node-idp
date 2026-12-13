# STEPS: run this project from a fresh clone

Follow the steps in order. Each one says what to run, where, and how to check it worked. Allow about **1 hour** the first time (most of it is waiting for AWS and for the platform host to install itself).

> **What you get:** a self-service platform. You upload a Node.js app as a ZIP, arrange its CI/CD by drag and drop, pick (or create) a server, and press one button. The platform creates a GitHub repo for the app, gives it keyless deploy access to your AWS account, pushes a GitHub Actions workflow, and deploys the app to EC2 with PM2 behind Nginx. After that, every push to the repo's `main` branch redeploys it.

> **Cost:** about **$50/month** while it is running (the platform host, a NAT instance, a load balancer, and each app server you create). `bash scripts/idp-down.sh` deletes everything, so you can run it for an afternoon for a few cents. See [Costs](#costs).

---

## 0. What you need before you start

**Tested on:** macOS (Apple Silicon), region `ap-south-1`. Other regions should work (set `AWS_REGION`) but are untested. Linux is not tested: install the tools listed in `scripts/Brewfile` yourself. Windows is not supported (use WSL2 at your own risk).

**Versions** (`setup-mac.sh` installs them): Node 24 LTS (22.13 or newer works), pnpm 12.22.0 (through corepack), Terraform 1.10 or newer, AWS CLI v2 and the `session-manager-plugin`, Docker with about 4 GB of RAM free for the monitoring stack. GitHub: a free organisation is enough.

> **Fork first.** The hosted platform downloads its code from GitHub, so you need **your own public copy** of this repo. Cloning the original is fine for reading, but `idp-up.sh` will then fail or deploy someone else's code. Do step 1.2 before anything else.

| Need | Notes |
|---|---|
| A Mac (Apple Silicon or Intel) | The setup script uses Homebrew. Linux works if you install the tools in `scripts/Brewfile` yourself. |
| **Docker** running | Docker Desktop or OrbStack. Used for the local database and the monitoring stack. |
| An **AWS account** | Use a normal IAM user, never the root user (steps below). |
| A **GitHub account** and a free **GitHub organisation** | The platform creates one repo per app inside that org. You must be an owner of the org. |
| **Your own copy of this repo on GitHub** | Fork it or push a clone to `<you>/<repo>`. The hosted platform downloads its code from GitHub, so it must be **public** and pushed. |

---

## 1. Create the accounts and keys (once, in your browser)

### 1.1 AWS

1. Sign in to your AWS account and open **IAM → Users → Create user** (for example `idp-admin`).
2. Give it the managed policy **AdministratorAccess** (the platform creates a VPC, roles, load balancers and more).
3. Open the user → **Security credentials** → **Create access key** (use case: Command Line Interface). Keep the access key ID and secret for step 3. **Turn on MFA** for this user as well.
4. Note your **12-digit account ID** (top right menu) and pick a region (the default is `ap-south-1`).
5. New accounts sometimes need verification before EC2 works. If a later step says *"account is currently blocked"*, open an *Account and billing* support case (free) and wait for AWS to unblock it.
6. Optional but wise: **Billing → Budgets**. The platform also creates a monthly budget alert for you (`BUDGET_MONTHLY_USD`, `BUDGET_ALERT_EMAIL`).

### 1.2 GitHub organisation and your platform repo

1. Create a free organisation (GitHub → your avatar → **Your organizations → New organization**). Remember its name: it is `GITHUB_ORG`. Every app repo will live there.
2. Put this project in a **public** repo you own, for example `<you>/node-idp`:
   - fork the original, or
   - `git clone` it, create an empty public repo, and `git remote set-url origin https://github.com/<you>/node-idp.git && git push -u origin main`.
3. Make sure the release tag the generated workflows use exists in **your** repo (the default is `modules-v0.3.0`):
   ```bash
   git ls-remote --tags origin 'modules-v*'
   # nothing listed? create it:
   git tag modules-v0.3.0 && git push origin modules-v0.3.0
   ```

### 1.3 GitHub OAuth App (sign-in)

GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App** (create it under your **personal** account, or under the org).

| Field | Value |
|---|---|
| Homepage URL | `http://127.0.0.1:5173` |
| Authorization callback URL / Redirect URI | `http://127.0.0.1:5173/api/auth/github/callback` |
| Wildcard matching, Device Flow | leave **off** |

Create it, note the **Client ID**, and **Generate a new client secret** (note it once). If you host the platform on AWS (step 6, Option A) you will later **add a second redirect URI** for the load balancer address: GitHub allows up to 10.

If your org restricts third-party apps, approve this app under the org's **Settings → Third-party access**, otherwise sign-in ends in `org_restricted`.

### 1.4 GitHub App (creates repos, pushes code)

Follow [`docs/GITHUB_APP.md`](docs/GITHUB_APP.md). In short: register an App in your org with the listed repository permissions (including **Administration**, **Variables**, **Secrets**, **Workflows**), generate a private key and save it as `.secrets/github-app.pem`, install the App on **all repositories** of the org, and note the **App ID** and the **Installation ID**.

---

## 2. Install the tools on your machine

```bash
git clone https://github.com/<you>/node-idp.git
cd node-idp
cp .env.example .env
```

Fill `.env` first (step 3), then run:

```bash
bash scripts/setup-mac.sh         # Homebrew tools, Node via fnm, pnpm, AWS CLI profile, session-manager-plugin
```

Open a **new terminal** afterwards so the new tools are on your PATH.

---

## 3. Fill in `.env`

`.env` is git-ignored. Never commit it or paste it anywhere. Empty values count as unset. These are the values **you** must provide:

| Key | Value |
|---|---|
| `AWS_ACCOUNT_ID` | your 12-digit account ID |
| `AWS_REGION` | for example `ap-south-1` |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | the IAM user's keys from step 1.1 |
| `BUDGET_ALERT_EMAIL` | where AWS emails budget alerts (or set `BUDGET_MONTHLY_USD=0`) |
| `GITHUB_ORG` | the organisation from step 1.2 |
| `GITHUB_PLATFORM_REPO` | `<you>/node-idp` |
| `MODULES_REF` | the tag from step 1.2 (default `modules-v0.3.0`) |
| `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | from step 1.3 |
| `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` | from step 1.4 (keep `GITHUB_APP_PRIVATE_KEY_FILE=.secrets/github-app.pem`) |
| `PLATFORM_INGRESS_CIDRS` | Option A only: `auto` (your current public IP) or CIDRs such as `203.0.113.7/32` |

Everything else has a working default (network ranges, NAT mode, ports, retention days). Secrets that you do not choose yourself (database password, session secret, Grafana password) are generated for you:

```bash
bash scripts/init-secrets.sh      # fills empty generated secrets; never overwrites, never prints
bash scripts/verify-prereqs.sh    # checks tools, .env and AWS access; refuses root keys
```

`verify-prereqs.sh` must finish without failures before you go on. Common fixes are listed in [Troubleshooting](#troubleshooting).

---

## 4. Install dependencies and run the checks

```bash
pnpm install
pnpm check            # format, lint, typecheck, unit tests, dependency rules (takes a minute or two)
```

Expected: it ends with no errors.

---

**Expected result** of `verify-prereqs.sh`: every line marked OK and a final summary with no failures (it also prints your AWS identity as the IAM user, never root).

## 5. Choose how to run the platform

### Option A (recommended): on AWS, with one command

The platform runs on its own small EC2 host (with its database, the monitoring stack, API, worker and UI). You do not need anything running on your laptop afterwards.

```bash
bash scripts/idp-up.sh
```

It: generates missing secrets, checks that your code is on GitHub, creates the shared AWS infrastructure (VPC, NAT, load balancer, IAM, buckets, SSM documents, the platform host), copies your configuration to AWS Parameter Store (secrets never touch Terraform state), waits for the host, and installs the platform on it. **The first run takes about 15 to 25 minutes.** Run it again any time to update; it is idempotent. Use `--ref <tag-or-branch>` to deploy another version of the platform code.

The code that runs on the host is what is on **GitHub** (`GITHUB_PLATFORM_REPO`, branch `main` by default), so push your changes first.

When it finishes it prints the address, for example:

```
Open it:  http://idp-alb-123456789.ap-south-1.elb.amazonaws.com:8080   (only from <your IP>/32; plain HTTP)
```

**What success looks like:** the last lines say the platform is healthy (API, worker, UI, database) and print the address. If it stops with an error, fix the cause and run `bash scripts/idp-up.sh` again: it resumes safely.

1. **Add that address as a redirect URI** in your GitHub OAuth App (step 1.3): `http://<that-address>/api/auth/github/callback`. The load balancer address changes every time the stack is rebuilt from scratch, so do this again after each rebuild (`idp-up.sh` reminds you).
2. Open the address in your browser **from the same network** (the load balancer only admits `PLATFORM_INGRESS_CIDRS`; it is plain HTTP, so keep that list to your own address). Sign in with GitHub.
3. No public address wanted? Leave `PLATFORM_INGRESS_CIDRS` empty and use the SSM tunnel instead: `bash scripts/idp-open.sh` opens the UI at `http://127.0.0.1:5173` (stop any local `pnpm dev:web` first). The OAuth callback from step 1.3 then stays as it is.
4. Grafana (monitoring) is on the same address: `http://<that-address>/grafana/`, user `admin`, password = `GRAFANA_ADMIN_PASSWORD` in your `.env`. Dashboard: *IDP overview*. (Without the load-balancer door: `bash scripts/idp-open.sh --grafana`, then http://127.0.0.1:3001/grafana/.)

### Option B: on your own machine

Use this to develop the platform. Set `PLATFORM_HOST_ENABLED=false` in `.env` and keep the OAuth callback at `http://127.0.0.1:5173/api/auth/github/callback`.

```bash
pnpm db:up && pnpm db:migrate                       # local Postgres 18 and the schema
( cd terraform && terraform init && terraform apply )   # shared AWS infra only (still needed to create servers)
pnpm start:api                                      # terminal 1: API on 127.0.0.1:3000
pnpm start:worker                                   # terminal 2: outbox relay and audit handlers
pnpm dev:web                                        # terminal 3: UI on http://127.0.0.1:5173
# optional monitoring: pnpm obs:init && pnpm obs:up   (Grafana on http://127.0.0.1:3001/grafana/)
```

---

## 6. Sign in and get your first app live

**First-run checklist** after signing in: the Dashboard shows API and database as OK; the Servers page loads (empty is normal); `http://<address>/api/readyz` answers `{"status":"ready",...}`. If the Apps page shows "Unexpected response", see Troubleshooting.


1. Open the platform and **Sign in with GitHub**. Organisation owners become `admin`, other members start as `viewer`. An admin promotes people to `developer` on the **Users** page.
2. **Prepare a sample app.** The ZIP needs `package.json` at its top level and a `start` script. The repo ships one:
   ```bash
   cd examples/hello-node && zip -r ../../hello-node.zip . -x ".github/*" && cd ../..
   ```
3. **Apps → New app**:
   - give it a **name** (3 to 40 lowercase letters, digits and `-`; it becomes the repo name, so it must not already exist in the org) and choose the ZIP;
   - arrange the **pipeline** by dragging modules (setup Node, install, test, build, package, ...). The page validates it live;
   - choose the **server**: create a new one (first time: `private + ALB`, `t3.micro`) or pick an existing one;
   - optional: build-time variables/secrets (for CI) and runtime settings (environment variables for the running app);
   - press **Create and deploy**.
4. Watch the steps: repo → server (first server takes 5 to 8 minutes to launch and install Node, PM2 and Nginx) → save settings → Apply (deploy role, load balancer route, workflow, first run).
5. When it finishes, the **Apps** page shows the app's **URL** (`http://<load-balancer>/<app>/`). Open it. The first deploy runs in the repo's **Actions** tab; the app page lists the runs.

### What happens when someone changes the repo

The generated workflow runs on every push to `main` (and on **Run workflow** in GitHub's Actions tab): it builds and tests in CI, uploads the tested build, then asks the server (through AWS Systems Manager, no SSH) to unpack it as a new release, check it on a spare port, switch to it and reload PM2. A broken version never goes live: the old one keeps running. Changes to the pipeline, port or server need a new **Apply** in the platform.

### Day-two actions on the app page

- **Status** (up / down), **Show logs**, **Roll back to the previous release** (admins), **Pipeline runs**.
- **Runtime settings** (environment variables for the app; secrets are encrypted; they reach the server on the next deploy).
- **Delete app** (admins): backs up the code and configuration for 10 days (`BACKUP_RETENTION_DAYS`), removes it from the servers, deletes the route and deploy role, deletes the repo.

---

## 7. Operate and update

| Task | Command |
|---|---|
| Update the hosted platform to the latest code on GitHub | `git push`, then `bash scripts/idp-up.sh` |
| Deploy a specific tag or branch | `bash scripts/idp-up.sh --ref <tag-or-branch>` |
| Open the UI / Grafana through the tunnel (no load-balancer door) | `bash scripts/idp-open.sh` / `--grafana` |
| Back up the local platform database | `pnpm db:backup` (lists/restores: `bash scripts/db-backup.sh`) |
| Read-only checks of the shared infrastructure | `bash scripts/verify-platform.sh` |
| Look at a server | `bash scripts/ssm-run.sh -s <server> -d Inspect` |

---

**Updating an existing install:** `git pull` (or your own changes), `pnpm install && pnpm check`, `git push` to your platform repo, then `bash scripts/idp-up.sh`. Database migrations run automatically on the host. Apps keep running during a platform update. If you change the pipeline modules, release a new `modules-v*` tag and set `MODULES_REF` to it.

## Security notes

- The load balancer door for the UI is **plain HTTP**. Keep `PLATFORM_INGRESS_CIDRS` to your own address(es), or leave it empty and use `idp-open.sh` (SSM tunnel, nothing public).
- Use an IAM **user** with MFA, never root keys. Rotate the access keys now and then, and delete them when you are done.
- `.env` and `.secrets/github-app.pem` are git-ignored: never commit, paste or screenshot them.
- The platform host's IAM role is broad (PowerUserAccess plus IAM under `/idp/`) because it creates infrastructure. Run it in an account you use for this project only.
- App deploy roles are per app environment and trusted only for the pinned reusable workflow tag; no static AWS keys are stored in GitHub.

## 8. Take everything down

```bash
bash scripts/idp-down.sh --plan     # list what would be destroyed; changes nothing
bash scripts/idp-down.sh            # destroy everything (asks you to type the AWS account ID once)
```

It destroys, in order: every app's route and deploy role, every app server, the Parameter Store entries, then the shared infrastructure and the platform host, and finally checks that nothing tagged for this project is left. **S3 buckets are deleted with their contents** (`FORCE_DESTROY_BUCKETS=true`), including backups of deleted apps. The platform's own database and monitoring data on the host go too. App repos stay on GitHub; delete them in GitHub (or use **Delete app** first). Bring everything back with `bash scripts/idp-up.sh`.

**Clean up outside AWS resources** if you are finished for good: delete the IAM user and its access keys, the GitHub App and OAuth App, the app repos in the org, and your fork. `bash scripts/teardown.sh --check` lists anything of the project still left in AWS.

---

## Costs

Approximate, `ap-south-1`, running 24/7:

| Item | About |
|---|---|
| Platform host (`t3.small`) | $15/month |
| NAT instance (default) | $3/month, plus about $4 for its public IPv4 |
| Application load balancer | $20 to 25/month |
| Each app server (`t3.micro`) | $8/month |
| S3, SSM, Parameter Store | cents |

Cheaper while experimenting: leave nothing running (`idp-down.sh`), or choose `NAT_MODE=none` while you have no servers. Set `BUDGET_MONTHLY_USD` to get an email alert.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `verify-prereqs.sh` says the keys are root keys or the wrong account | Use IAM user keys, and make `AWS_ACCOUNT_ID` match them. Exported `AWS_*` variables in your shell override `.env`: `unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY`. |
| `RunInstances ... account is currently blocked` | AWS account verification. Open an *Account and billing* support case (free). |
| Terraform hangs on "Still creating..." for the NAT or a server | Probably `InsufficientInstanceCapacity`. Check CloudTrail (`RunInstances`), then set `NAT_AZ_INDEX=1` or `NAT_INSTANCE_TYPE=t3.micro` and apply again. On a Free Plan account only Free Tier instance types work (`t3.micro`, `t3.small`, `t4g.micro`, ...). |
| Sign-in: *"The redirect_uri is not associated with this application"* | The address in your browser is not a redirect URI of the OAuth App. Add `http://<address>/api/auth/github/callback` exactly (no trailing slash, no spaces). |
| Sign-in ends in `org_restricted` | Approve the OAuth App in the org: **Settings → Third-party access**. |
| *"Unexpected response from /apps"* (or another page) | A **stale API process** from an older version is still running. Stop it and start `pnpm start:api` again (`ps -eo pid,command \| grep "node src/main.ts"`). |
| Repo creation fails: *"A repository with this name already exists"* | Pick another app name; names are repo names in the org. |
| GitHub App calls fail with 403 | A permission is missing or not yet accepted. Add it on the App page, then accept it on the installation page (org → Settings → GitHub Apps → Configure). |
| `idp-up.sh`: *"ref does not exist on github.com/..."* | Push your branch/tag to `GITHUB_PLATFORM_REPO` first. |
| Port 5173 is in use when opening the tunnel | Stop `pnpm dev:web`, or the other process using it. |
| The page opened through the load balancer times out | Your IP changed. Run `bash scripts/idp-up.sh` again (with `PLATFORM_INGRESS_CIDRS=auto`) to refresh the allowed address. |
| `pnpm install` refuses a brand-new package version | pnpm holds back versions younger than a few days (a supply-chain control). Pin an older version; do not add exceptions. |
| Anything else on the hosted platform | Read its logs: `bash scripts/idp-open.sh` is not needed; run `aws ssm start-session --target <platform-instance-id>` then `sudo journalctl -u idp-api -n 100`, or `tail /opt/idp/.logs/api.log`. |

---

## Where to read more

- [`README.md`](README.md): overview and the commands at a glance.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): the design and every decision (D1 to D36).
- [`docs/GITHUB_APP.md`](docs/GITHUB_APP.md): registering the GitHub App.
- [`terraform/README.md`](terraform/README.md), [`scripts/README.md`](scripts/README.md), [`observability/README.md`](observability/README.md): the infrastructure, scripts and monitoring in detail.
- [`PROJECT_STEPS.md`](PROJECT_STEPS.md): how the project was built, milestone by milestone.
