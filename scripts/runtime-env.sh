#!/usr/bin/env bash
# An app's runtime settings in AWS Parameter Store: /<prefix>/apps/<app>/<env>/<NAME>.
# Plain variables are String parameters, secrets are SecureString (encrypted). The
# server's IDP-DeployRelease reads them into the app's .env at deploy time.
# Values travel on stdin or in a mode-600 temp file, never on a command line.
#
# Usage (repo root):
#   echo '{"API_URL":{"value":"https://x","secret":false},"DB_PASSWORD":{"value":"...","secret":true}}' \
#     | bash scripts/runtime-env.sh put -a <app> -e <env>
#   bash scripts/runtime-env.sh list -a <app> -e <env>      # JSON; secret values are never shown
#   bash scripts/runtime-env.sh delete -a <app> -e <env> -n <NAME>
#   bash scripts/runtime-env.sh delete-app -a <app>          # every environment
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

cmd=${1:-}; shift || true
app='' env_name='' name=''
while [ $# -gt 0 ]; do
  case $1 in
    -a) app=${2:-}; shift 2 ;;
    -e) env_name=${2:-}; shift 2 ;;
    -n) name=${2:-}; shift 2 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
case $cmd in put|list|delete|delete-app) ;; *) die "usage: runtime-env.sh <put|list|delete|delete-app> -a <app> [-e <env>] [-n <NAME>]" ;; esac
[[ $app =~ ^[a-z][a-z0-9-]{1,38}[a-z0-9]$ ]] || die "-a: app name, 3-40 of a-z 0-9 -"
if [ "$cmd" != delete-app ]; then
  [[ $env_name =~ ^[a-z][a-z0-9-]{1,18}[a-z0-9]$ ]] || die "-e: environment name, e.g. dev"
fi
if [ "$cmd" = delete ]; then
  [[ $name =~ ^[A-Z][A-Z0-9_]{0,63}$ ]] || die "-n: setting name, A-Z 0-9 _"
fi

require_env_file
tf_applied || die "the root stack isn't applied yet"
prefix=$(tf_out name_prefix)
base="/$prefix/apps/$app"
have jq || die "jq is needed (brew install jq)"

case $cmd in
  put)
    input=$(cat)
    # Validate everything before writing anything.
    jq -e 'type == "object" and length > 0 and length <= 100 and
           (to_entries | all(.key | test("^[A-Z][A-Z0-9_]{0,63}$"))) and
           (to_entries | all(.value | (.value | type == "string" and length <= 8192) and (.secret | type == "boolean")))' \
      <<<"$input" >/dev/null || die "stdin must be a JSON object of NAME -> {value, secret}"
    tmp=$(mktemp)
    trap 'rm -f "$tmp"' EXIT
    chmod 600 "$tmp"
    while IFS= read -r key; do
      jq -j --arg k "$key" '.[$k].value' <<<"$input" >"$tmp"
      if [ "$(jq -r --arg k "$key" '.[$k].secret' <<<"$input")" = true ]; then type=SecureString; else type=String; fi
      # Parameter Store does not accept empty values.
      [ -s "$tmp" ] || die "$key: empty values are not supported"
      idp_aws ssm put-parameter --name "$base/$env_name/$key" --type "$type" --overwrite \
        --value "file://$tmp" >/dev/null || die "could not store $key"
    done < <(jq -r 'keys[]' <<<"$input")
    ;;
  list)
    idp_aws ssm get-parameters-by-path --path "$base/$env_name/" --with-decryption --query 'Parameters[].{n:Name,t:Type,v:Value}' --output json \
      | jq -c '[.[] | {name: (.n | split("/") | last), secret: (.t == "SecureString"), value: (if .t == "SecureString" then null else .v end)}] | sort_by(.name)'
    ;;
  delete)
    idp_aws ssm delete-parameter --name "$base/$env_name/$name" >/dev/null 2>&1 || true
    ;;
  delete-app)
    names=$(idp_aws ssm get-parameters-by-path --path "$base/" --recursive --query 'Parameters[].Name' --output text | tr '\t' '\n' | sed '/^$/d')
    batch=()
    while IFS= read -r n; do
      [ -n "$n" ] || continue
      batch+=("$n")
      if [ "${#batch[@]}" -eq 10 ]; then idp_aws ssm delete-parameters --names "${batch[@]}" >/dev/null; batch=(); fi
    done <<<"$names"
    if [ "${#batch[@]}" -gt 0 ]; then idp_aws ssm delete-parameters --names "${batch[@]}" >/dev/null; fi
    ;;
esac
