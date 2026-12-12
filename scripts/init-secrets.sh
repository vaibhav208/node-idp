#!/usr/bin/env bash
# Fill empty generated secrets in .env with random values.
# Never overwrites a value that is already set, and never prints secrets.
#
# Usage (repo root):  bash scripts/init-secrets.sh
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

# Secrets the platform generates itself. Keys you get from AWS or GitHub
# (AWS_SECRET_ACCESS_KEY, GITHUB_OAUTH_CLIENT_SECRET, ...) are set by hand.
GENERATED_KEYS="POSTGRES_PASSWORD SESSION_SECRET GRAFANA_ADMIN_PASSWORD"

case ${1:-} in -h|--help) sed -n '2,5p' "$0"; exit 0 ;; '') ;; *) die "unknown option: $1" ;; esac
require_env_file
have openssl || die "openssl not found"

step "Generated secrets in .env"
changed=0
for key in $GENERATED_KEYS; do
  if [ -n "$(env_get "$key")" ]; then
    ok "$key already set (left unchanged)"
    continue
  fi
  # 32 random bytes as hex: safe in URLs, shells and Postgres connection strings.
  value=$(openssl rand -hex 32)
  env_fill "$key" "$value"
  unset value
  ok "$key generated"
  changed=1
done

chmod 600 "$IDP_ENV_FILE"
ok ".env permissions set to 600 (only you can read it)"
[ "$changed" = 1 ] && info "Back up .env somewhere private (a password manager), never in git."
exit 0
