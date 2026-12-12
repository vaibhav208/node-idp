# scripts/

Operator scripts. Bash, shellcheck-clean, and portable between macOS (bash 3.2, BSD tools) and Linux (GNU). Run them from the repo root. None of them print secret values.

| Script | What it does | Milestone |
|---|---|---|
| `setup-mac.sh` | Installs the toolchain from `Brewfile` with Homebrew, plus Docker (`--docker docker-desktop\|orbstack\|none`), Node from `.node-version` via fnm, and pnpm via corepack. Adds fnm and psql to `~/.zshrc`, and writes the AWS CLI profile (`AWS_PROFILE`) from the keys in `.env`. Safe to re-run. | M0.2 |
| `init-secrets.sh` | Fills empty generated secrets in `.env` (`POSTGRES_PASSWORD`, `SESSION_SECRET`) with random values and sets `.env` to mode 600. Never overwrites. | M0.2 |
| `verify-prereqs.sh` | Read-only checks: tool versions, `.env` contents and permissions, exported `AWS_*` overrides, AWS identity (fails on root keys or a wrong account), EC2 availability, `gh` login. `--offline` skips network checks. | M0.2 |
| `lib/common.sh` | Shared helpers: `env_get` (reads one key from `.env` without exporting it), `idp_aws` / `idp_aws_env` (AWS CLI or a subshell with the credentials `.env` selects), version checks, output, `tf_out` (root Terraform outputs). | M0.2 |
| `verify-platform.sh` | Read-only checks of the root stack: buckets (versioned, private, encrypted, TLS only), VPC, subnets, S3 endpoint, NAT and the private default route, instance profile, boundary, OIDC provider, SSM Documents, budget, and IAM policy **simulations** proving the operator role can run only IDP documents on `idp:role=node-host` instances and can't open shell sessions. | M0.3 |
| `teardown.sh` | Deletes the whole root stack (`--plan` previews, `--check` only looks for leftovers). Refuses while per-server stacks still have state, asks you to type the account ID, then lists anything still tagged `idp:project=<prefix>` or under IAM path `/idp/`. | M0.3 |
| `ssm/*.sh` | Scripts that Terraform turns into SSM Documents (POSIX sh, run on servers as root): `inspect.sh` → `IDP-Inspect` (read-only report), `bootstrap-host.sh` → `IDP-BootstrapHost` (Node from nodejs.org with SHA-256 check, PM2 as user `idp` via systemd, Nginx with `/idp-health`, swap; parameter `NodeMajor` validated by `allowedPattern`; safe to re-run). | M0.3, M0.4a |
| `tf.sh` | Runs a per-server/per-app stack for one instance: `plan\|apply\|destroy\|output\|show\|state -s <stack> -i <name> [-- args]`. Sets the S3 backend (`stacks/<stack>/<name>.tfstate`, native locking), a per-instance working dir, credentials from `.env` (subshell only) and `prefix/account_id/region/name`; uses `instances/<name>.tfvars.json` when present. | M0.4a |
| `ssm-run.sh` | Runs an IDP document on a server by its `idp:server` tag **as the operator role** (assumed for 1 h): `-s web-1 -d Inspect [-p Name=Value]`. Waits and prints the output; exit 1 unless Success. | M0.4a |
