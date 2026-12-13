#!/usr/bin/env bash
# Bring the whole IDP up with one command (D36): the shared AWS infrastructure, the
# platform host, its configuration, and the platform itself on it (database, API,
# worker, UI and the monitoring stack). Safe to run again: it updates in place.
#
#   bash scripts/idp-up.sh [--ref <git tag or branch>]   (default: main)
#
# Needs PLATFORM_HOST_ENABLED=true in .env, the code pushed to GitHub, and Docker/Terraform
# on this machine (scripts/setup-mac.sh). Afterwards: bash scripts/idp-open.sh
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

ref=main
while [ $# -gt 0 ]; do
  case $1 in
    --ref) ref=${2:-}; shift 2 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
[[ $ref =~ ^[A-Za-z0-9._/-]{1,60}$ ]] || die "--ref: a git tag or branch name"

require_env_file
have terraform || die "terraform not found (bash scripts/setup-mac.sh)"
have jq || die "jq not found (bash scripts/setup-mac.sh)"
[ "$(env_get PLATFORM_HOST_ENABLED | tr '[:upper:]' '[:lower:]')" = true ] ||
  die "set PLATFORM_HOST_ENABLED=true in .env (this script hosts the platform on EC2)"
repo=$(env_get GITHUB_PLATFORM_REPO)
[[ $repo =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "set GITHUB_PLATFORM_REPO=<owner>/<repo> in .env"

step "Secrets"
bash "$IDP_ROOT/scripts/init-secrets.sh" >/dev/null && ok "generated secrets are present in .env"

step "Is the code on GitHub? The host runs exactly what is there ($repo @ $ref)"
remote=$(git -C "$IDP_ROOT" ls-remote "https://github.com/$repo.git" "$ref" 2>/dev/null | head -n 1 | cut -f1)
[ -n "$remote" ] || die "$ref does not exist on github.com/$repo (push it first)"
local_head=$(git -C "$IDP_ROOT" rev-parse HEAD)
if [ "$ref" = main ] && [ "$remote" != "$local_head" ]; then
  warn "GitHub main is $(printf %.7s "$remote"), your checkout is $(printf %.7s "$local_head"): the host gets GitHub's version (git push first if that is not what you want)"
fi
ok "$ref is $(printf %.7s "$remote")"

# PLATFORM_INGRESS_CIDRS: who may open the UI through the ALB (empty = nobody; use the tunnel).
# `auto` means this machine's current public address.
cidrs=$(env_get PLATFORM_INGRESS_CIDRS)
if [ "$cidrs" = auto ]; then
  myip=$(curl -fsS -m 5 https://checkip.amazonaws.com | tr -d '[:space:]')
  [[ $myip =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "could not find this machine's public address for PLATFORM_INGRESS_CIDRS=auto"
  cidrs="$myip/32"
  info "UI access through the ALB: $cidrs (this machine)"
fi
if [ -n "$cidrs" ]; then
  TF_VAR_platform_ingress_cidrs=$(jq -nc --arg c "$cidrs" '$c | split(",") | map(gsub("^\\s+|\\s+$"; ""))')
  export TF_VAR_platform_ingress_cidrs
fi

step "Shared AWS infrastructure and the platform host (terraform apply)"
terraform -chdir="$IDP_TF_DIR" init -input=false >/dev/null
terraform -chdir="$IDP_TF_DIR" apply -auto-approve -input=false ${NO_COLOR:+-no-color} >/tmp/idp-up-terraform.log 2>&1 ||
  { tail -20 /tmp/idp-up-terraform.log >&2; die "terraform apply failed (full log: /tmp/idp-up-terraform.log)"; }
grep -E '^(Apply complete|No changes)' /tmp/idp-up-terraform.log | tail -n 1
instance=$(tf_out platform_instance_id)
[ -n "$instance" ] || die "the root stack has no platform host: is PLATFORM_HOST_ENABLED=true and terraform apply finished?"

platform_url=$(tf_out platform_url)
step "Platform configuration to Parameter Store"
IDP_PUBLIC_URL_HOST=$platform_url bash "$IDP_ROOT/scripts/platform-config.sh" push

step "Waiting for the host ($instance) to register with SSM"
for _ in $(seq 1 60); do
  ping=$(idp_aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$instance" \
    --query 'InstanceInformationList[0].PingStatus' --output text 2>/dev/null || true)
  [ "$ping" = Online ] && break
  sleep 10
done
[ "${ping:-}" = Online ] || die "the host did not come online in SSM within 10 minutes"
ok "online"

step "Installing the platform on the host (first run takes about 10 minutes)"
doc="$(tf_out document_prefix)-PlatformSetup"
prefix=$(env_get IDP_NAME_PREFIX); prefix=${prefix:-idp}
params=$(jq -nc --arg ref "$ref" --arg repo "$repo" --arg cfg "/$prefix/platform" \
  '{PlatformRef: [$ref], PlatformRepo: [$repo], ConfigParam: [$cfg]}')
cmd_id=$(idp_aws ssm send-command --document-name "$doc" --instance-ids "$instance" --parameters "$params" \
  --comment "idp-up" --timeout-seconds 1800 --query 'Command.CommandId' --output text)
info "command $cmd_id"
deadline=$(( $(date +%s) + 1800 ))
while :; do
  status=$(idp_aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$instance" --query Status --output text 2>/dev/null || echo Pending)
  case $status in Pending|InProgress|Delayed) ;; *) break ;; esac
  [ "$(date +%s)" -lt "$deadline" ] || die "still $status after 30 minutes; see: aws ssm get-command-invocation --command-id $cmd_id --instance-id $instance"
  sleep 10
done
out=$(idp_aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$instance" --output json)
jq -r '.StandardOutputContent' <<<"$out" | tail -n 25
if [ "$status" != Success ]; then
  jq -r '.StandardErrorContent' <<<"$out" | tail -n 15 >&2
  die "the platform setup finished as $status"
fi

step "Done"
ok "the platform is up on $instance"
if [ -n "$platform_url" ]; then
  ok "Open it:  $platform_url   (only from $cidrs; plain HTTP)"
  warn "Set the GitHub OAuth App's callback URL to: $platform_url/api/auth/github/callback (the ALB address changes whenever the stack is rebuilt)"
else
  info "Open it:   bash scripts/idp-open.sh        (an SSM tunnel; nothing is exposed to the internet)"
fi
info "Monitoring: Grafana is at <address>/grafana/ (same door as the UI); or: bash scripts/idp-open.sh --grafana"
info "Take it all down again: bash scripts/idp-down.sh"
