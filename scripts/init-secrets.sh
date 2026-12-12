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
GENERATED_KEYS="POSTGRES_PASSWORD SESSION_SECRET"

case ${1:-} in -h|--help) sed -n '2,5p' "$0"; exit 0 ;; '') ;; *) die "unknown option: $1" ;; esac
require_env_file
have openssl || die "openssl not found"

# set_empty_key KEY VALUE: give every empty `KEY=` line in .env the value.
# Pure bash (no sed/awk), so the value never appears in a process's argv.
set_empty_key() {
  local key=$1 value=$2 tmp line cr name rest
  tmp=$(mktemp "$IDP_ENV_FILE.XXXXXX")
  chmod 600 "$tmp"
  while IFS= read -r line || [ -n "$line" ]; do
    cr=''
    case $line in *$'\r') cr=$'\r'; line=${line%$'\r'} ;; esac
    name=${line%%=*}
    name=${name#"${name%%[![:space:]]*}"}
    name=${name#export }
    name=${name%"${name##*[![:space:]]}"}
    rest=${line#*=}
    rest=${rest%%#*}
    rest=${rest//[[:space:]\"\']/}
    if [ "$name" = "$key" ] && [ "$line" != "${line#*=}" ] && [ -z "$rest" ]; then
      line="$key=$value"
    fi
    printf '%s%s\n' "$line" "$cr"
  done <"$IDP_ENV_FILE" >"$tmp"
  mv "$tmp" "$IDP_ENV_FILE"
}

step "Generated secrets in .env"
changed=0
for key in $GENERATED_KEYS; do
  if [ -n "$(env_get "$key")" ]; then
    ok "$key already set (left unchanged)"
    continue
  fi
  # 32 random bytes as hex: safe in URLs, shells and Postgres connection strings.
  value=$(openssl rand -hex 32)
  if grep -qE "^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=" "$IDP_ENV_FILE"; then
    set_empty_key "$key" "$value"
  else
    if [ -s "$IDP_ENV_FILE" ] && [ -n "$(tail -c 1 "$IDP_ENV_FILE")" ]; then printf '\n' >>"$IDP_ENV_FILE"; fi
    printf '%s=%s\n' "$key" "$value" >>"$IDP_ENV_FILE"
  fi
  unset value
  [ -n "$(env_get "$key")" ] || die "could not set $key"
  ok "$key generated"
  changed=1
done

chmod 600 "$IDP_ENV_FILE"
ok ".env permissions set to 600 (only you can read it)"
[ "$changed" = 1 ] && info "Back up .env somewhere private (a password manager), never in git."
exit 0
