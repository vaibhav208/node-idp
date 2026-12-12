# scripts/

Operator scripts. Bash, shellcheck-clean, and portable between macOS (bash 3.2, BSD tools) and Linux (GNU). Run them from the repo root. None of them print secret values.

| Script | What it does | Milestone |
|---|---|---|
| `setup-mac.sh` | Installs the toolchain from `Brewfile` with Homebrew, plus Docker (`--docker docker-desktop\|orbstack\|none`), Node from `.node-version` via fnm, and pnpm via corepack. Adds fnm and psql to `~/.zshrc`, and writes the AWS CLI profile (`AWS_PROFILE`) from the keys in `.env`. Safe to re-run. | M0.2 |
| `init-secrets.sh` | Fills empty generated secrets in `.env` (`POSTGRES_PASSWORD`, `SESSION_SECRET`) with random values and sets `.env` to mode 600. Never overwrites. | M0.2 |
| `verify-prereqs.sh` | Read-only checks: tool versions, `.env` contents and permissions, exported `AWS_*` overrides, AWS identity (fails on root keys or a wrong account), EC2 availability, `gh` login. `--offline` skips network checks. | M0.2 |
| `lib/common.sh` | Shared helpers: `env_get` (reads one key from `.env` without exporting it), `idp_aws` (AWS CLI with the credentials `.env` selects), version checks, output, `tf_out` (root Terraform outputs). | M0.2 |
| `verify-platform.sh` | Read-only checks of the root stack: buckets (versioned, private, encrypted, TLS only), VPC, subnets, S3 endpoint, NAT and the private default route, instance profile, boundary, OIDC provider, SSM Documents, budget, and IAM policy **simulations** proving the operator role can run only IDP documents on `idp:role=node-host` instances and can't open shell sessions. | M0.3 |
| `teardown.sh` | Deletes the whole root stack (`--plan` previews, `--check` only looks for leftovers). Refuses while per-server stacks still have state, asks you to type the account ID, then lists anything still tagged `idp:project=<prefix>` or under IAM path `/idp/`. | M0.3 |
| `ssm/*.sh` | Scripts that Terraform turns into SSM Documents (POSIX sh, run on servers): `inspect.sh` → `IDP-Inspect`. | M0.3 |
| `tf.sh`, `ssm-run.sh` | Planned. | M0.4a |
