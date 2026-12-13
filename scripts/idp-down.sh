#!/usr/bin/env bash
# Take the whole IDP down with one command (D36): every server and app stack, the platform
# host, the shared infrastructure, the platform's configuration in Parameter Store, and the
# leftovers check. It asks you to type the AWS account ID once.
#
#   bash scripts/idp-down.sh            delete everything (asks first)
#   bash scripts/idp-down.sh --plan     list what would be deleted (changes nothing)
#
# Everything on the platform host goes with it, including the platform's database and the
# monitoring data. The apps' code stays in their GitHub repos; run `pnpm db:backup`-style
# dumps first if you want the platform's own data. Bring it back with: bash scripts/idp-up.sh
# shellcheck disable=SC2016 # backticks in --query are JMESPath literals, not shell
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

plan=''
case ${1:-} in
  --plan) plan=1 ;;
  -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
  '') ;;
  *) die "unknown option: $1" ;;
esac
require_env_file
have terraform || die "terraform not found"
have jq || die "jq not found"
account=$(env_get AWS_ACCOUNT_ID)
caller=$(idp_aws sts get-caller-identity --query Account --output text 2>/dev/null) || die "AWS credentials from .env don't work"
[ "$caller" = "$account" ] || die "credentials belong to another account than AWS_ACCOUNT_ID"
tf_applied || { warn "no root state here: running the leftovers check only"; exec bash "$IDP_ROOT/scripts/teardown.sh" --check; }

bucket=$(tf_out state_bucket)
keys=$(idp_aws s3api list-objects-v2 --bucket "$bucket" --prefix stacks/ \
  --query 'Contents[?ends_with(Key, `.tfstate`)].Key' --output text 2>/dev/null | tr '\t' '\n' | sed '/^$/d;/^None$/d' || true)

step "Stacks that will be destroyed first"
if [ -n "$keys" ]; then while IFS= read -r k; do printf '      %s\n' "$k"; done <<<"$keys"; else info "none"; fi
if [ -n "$plan" ]; then
  info "then the shared infrastructure and the platform host (terraform destroy), and the leftovers check"
  exit 0
fi

step "This deletes EVERYTHING the IDP created in account $account: servers, apps' AWS side, the platform host and its data, the network, buckets, IAM."
printf '\n  Type the account ID to continue: '
read -r answer
[ "$answer" = "$account" ] || die "not confirmed; nothing was deleted"

# Destroy needs the stack's required inputs to exist, not their real values, with one
# exception: the app route looks its server up by tag, so that name is read from its state.
destroy_stack() {
  local key=$1 stack name state server vars=()
  stack=$(cut -d/ -f2 <<<"$key"); name=$(cut -d/ -f3 <<<"$key"); name=${name%.tfstate}
  case $stack in
    app-route)
      state=$(idp_aws s3 cp --only-show-errors "s3://$bucket/$key" -)
      server=$(jq -r '[.. | objects | select(has("idp:server")) | ."idp:server"] | first // empty' <<<"$state")
      priority=$(jq -r '[.resources[] | select(.type == "aws_lb_listener_rule") | .instances[0].attributes.priority] | first // 100' <<<"$state")
      vars=(-var "server=${server:-unknown-server}" -var "priority=$priority") ;;
    app-deploy-access)
      vars=(-var "app=${name%-*}" -var "environment=${name##*-}" -var server=unknown-server \
        -var github_repo=unknown -var github_repo_id=1 -var github_org_id=1) ;;
    ec2-node-host) vars=() ;;
    *) die "unknown stack type in state: $key" ;;
  esac
  step "Destroying $stack/$name"
  bash "$IDP_ROOT/scripts/tf.sh" destroy -s "$stack" -i "$name" -- ${vars[@]+"${vars[@]}"} -auto-approve
}
# Routes and deploy roles first, servers last.
for stack in app-route app-deploy-access ec2-node-host; do
  while IFS= read -r key; do
    [ -n "$key" ] && [ "$(cut -d/ -f2 <<<"$key")" = "$stack" ] && destroy_stack "$key"
  done <<<"$keys"
done

step "The shared infrastructure and the platform host"
bash "$IDP_ROOT/scripts/teardown.sh" --yes
