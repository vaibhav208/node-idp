#!/usr/bin/env bash
# Delete ALL shared AWS infrastructure created by terraform/ (M0.3), then
# check that nothing tagged with this IDP is left behind.
#
# Usage (repo root):
#   bash scripts/teardown.sh --plan    show what would be deleted (changes nothing)
#   bash scripts/teardown.sh           delete everything (asks you to type the account ID)
#   bash scripts/teardown.sh --check   only look for leftovers (changes nothing)
#   bash scripts/teardown.sh --yes     delete without asking (used by scripts/idp-down.sh, which asks first)
#
# Refuses while per-server stacks still have state in the state bucket:
# destroy those first, or their servers would be orphaned.
# Buckets are emptied first when FORCE_DESTROY_BUCKETS=true (the default).
# Exit code: 0 = done and nothing left, 1 = refused, failed or leftovers found.
# shellcheck disable=SC2016 # backticks in --query are JMESPath literals, not shell
set -uo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

mode=destroy
assume_yes=''
case ${1:-} in
  --plan) mode=plan ;;
  --check) mode=check ;;
  --yes) assume_yes=1 ;;
  -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
  '') ;;
  *) die "unknown option: $1 (see --help)" ;;
esac

require_env_file
have jq || die "jq not found (bash scripts/setup-mac.sh)"
have terraform || die "terraform not found (bash scripts/setup-mac.sh)"

prefix=$(env_get IDP_NAME_PREFIX); prefix=${prefix:-idp}
account=$(env_get AWS_ACCOUNT_ID)
region=$(env_get AWS_REGION)
caller=$(idp_aws sts get-caller-identity --query Account --output text 2>/dev/null) ||
  die "AWS credentials from .env don't work (bash scripts/verify-prereqs.sh)"
[ "$caller" = "$account" ] || die "credentials belong to another account than AWS_ACCOUNT_ID in .env"

# ec2_alive ARN: true if the EC2 resource behind ARN still exists. The tagging
# API keeps listing deleted resources for a while, so EC2 has the final say.
# Unknown resource types count as alive (better a false alarm than a miss).
ec2_alive() {
  local type=${1##*:} id live
  id=${type#*/}; type=${type%%/*}
  case $type in
    instance)            live=$(idp_aws ec2 describe-instances --instance-ids "$id" --query 'length(Reservations[].Instances[?State.Name!=`terminated`][])' --output text 2>/dev/null) ;;
    volume)              live=$(idp_aws ec2 describe-volumes --volume-ids "$id" --query 'length(Volumes)' --output text 2>/dev/null) ;;
    subnet)              live=$(idp_aws ec2 describe-subnets --subnet-ids "$id" --query 'length(Subnets)' --output text 2>/dev/null) ;;
    vpc)                 live=$(idp_aws ec2 describe-vpcs --vpc-ids "$id" --query 'length(Vpcs)' --output text 2>/dev/null) ;;
    security-group)      live=$(idp_aws ec2 describe-security-groups --group-ids "$id" --query 'length(SecurityGroups)' --output text 2>/dev/null) ;;
    security-group-rule) live=$(idp_aws ec2 describe-security-group-rules --security-group-rule-ids "$id" --query 'length(SecurityGroupRules)' --output text 2>/dev/null) ;;
    vpc-endpoint)        live=$(idp_aws ec2 describe-vpc-endpoints --vpc-endpoint-ids "$id" --query 'length(VpcEndpoints[?State!=`deleted`])' --output text 2>/dev/null) ;;
    route-table)         live=$(idp_aws ec2 describe-route-tables --route-table-ids "$id" --query 'length(RouteTables)' --output text 2>/dev/null) ;;
    internet-gateway)    live=$(idp_aws ec2 describe-internet-gateways --internet-gateway-ids "$id" --query 'length(InternetGateways)' --output text 2>/dev/null) ;;
    natgateway)          live=$(idp_aws ec2 describe-nat-gateways --nat-gateway-ids "$id" --query 'length(NatGateways[?State!=`deleted`])' --output text 2>/dev/null) ;;
    elastic-ip)          live=$(idp_aws ec2 describe-addresses --allocation-ids "$id" --query 'length(Addresses)' --output text 2>/dev/null) ;;
    network-interface)   live=$(idp_aws ec2 describe-network-interfaces --network-interface-ids "$id" --query 'length(NetworkInterfaces)' --output text 2>/dev/null) ;;
    *) return 0 ;;
  esac
  # NotFound errors leave $live empty: the resource is gone.
  [ "${live:-0}" -gt 0 ] 2>/dev/null
}

# leftovers: anything still tagged idp:project=<prefix>, plus IAM roles under
# /idp/ (IAM isn't always in the regional tagging API).
leftovers() {
  local arns roles n=0 stale=0
  step "Leftover check (tag idp:project=$prefix, IAM path /idp/)"
  arns=$(idp_aws resourcegroupstaggingapi get-resources --tag-filters "Key=idp:project,Values=$prefix" \
    --query 'ResourceTagMappingList[].ResourceARN' --output text 2>/dev/null | tr '\t' '\n' | sed '/^$/d')
  if [ -n "$arns" ]; then
    while IFS= read -r arn; do
      case $arn in
        arn:aws:ec2:*) if ! ec2_alive "$arn"; then stale=$((stale + 1)); continue; fi ;;
      esac
      fail "still exists: $arn"; n=$((n + 1))
    done <<<"$arns"
  fi
  roles=$(idp_aws iam list-roles --path-prefix /idp/ --query 'Roles[].RoleName' --output text 2>/dev/null | tr '\t' '\n' | sed '/^$/d')
  if [ -n "$roles" ]; then
    while IFS= read -r r; do fail "IAM role still exists: $r"; n=$((n + 1)); done <<<"$roles"
  fi
  left=$(idp_aws ssm get-parameters-by-path --path "/$prefix/apps/" --recursive --query 'length(Parameters)' --output text 2>/dev/null || echo 0)
  if [ "${left:-0}" -gt 0 ] 2>/dev/null; then fail "$left app setting(s) still in Parameter Store under /$prefix/apps/"; n=$((n + 1)); fi
  [ "$stale" -gt 0 ] && info "$stale deleted EC2 resource(s) still listed by the tagging API (it lags); EC2 confirms they are gone"
  if [ "$n" -eq 0 ]; then
    ok "nothing left in account $account ($region)"
  else
    info "Delete these by hand, or fix the cause and run: bash scripts/teardown.sh --check"
  fi
  return "$n"
}

if [ "$mode" = check ]; then
  leftovers; exit $?
fi

if ! tf_applied; then
  warn "no root state in terraform/: nothing for Terraform to destroy"
  leftovers; exit $?
fi

# ---------------------------------------------------------------- per-server stacks
step "Per-server stacks"
bucket=$(tf_out state_bucket)
stacks=$(idp_aws s3api list-objects-v2 --bucket "$bucket" --prefix stacks/ \
  --query 'Contents[?ends_with(Key, `.tfstate`)].Key' --output text 2>/dev/null | tr '\t' '\n' | sed '/^$/d;/^None$/d')
if [ -n "$stacks" ]; then
  fail "these stacks still have state; destroy them first (bash scripts/tf.sh destroy -s <stack> -i <name>):"
  printf '      %s\n' "$stacks"
  exit 1
fi
ok "none"

if [ "$mode" = plan ]; then
  step "terraform plan -destroy (changes nothing)"
  terraform -chdir="$IDP_TF_DIR" plan -destroy -input=false ${NO_COLOR:+-no-color}
  exit $?
fi

# ---------------------------------------------------------------- confirm
step "This deletes, in account $account ($region), everything Terraform created for '$prefix':"
info "S3 buckets $(tf_out state_bucket) and $(tf_out artifacts_bucket) WITH their contents,"
info "the VPC and NAT ($(tf_out nat_mode)), IAM roles, the permissions boundary, the GitHub OIDC provider,"
info "the SSM Documents and the budget. It cannot be undone (terraform apply recreates it empty)."
if [ -z "$assume_yes" ]; then
  printf '\n  Type the account ID to continue: '
  read -r answer
  [ "$answer" = "$account" ] || die "not confirmed; nothing was deleted"
fi

step "Parameter Store entries (/$prefix/apps/ runtime settings, /$prefix/platform/ config)"
params=$(for path in "/$prefix/apps/" "/$prefix/platform/"; do
  idp_aws ssm get-parameters-by-path --path "$path" --recursive --query 'Parameters[].Name' --output text 2>/dev/null | tr '\t' '\n'
done | sed '/^$/d;/^None$/d')
if [ -n "$params" ]; then
  batch=()
  while IFS= read -r n; do
    batch+=("$n")
    if [ "${#batch[@]}" -eq 10 ]; then idp_aws ssm delete-parameters --names "${batch[@]}" >/dev/null; batch=(); fi
  done <<<"$params"
  if [ "${#batch[@]}" -gt 0 ]; then idp_aws ssm delete-parameters --names "${batch[@]}" >/dev/null; fi
  ok "deleted $(printf '%s\n' "$params" | wc -l | tr -d ' ') setting(s)"
else
  ok "none"
fi

step "terraform destroy"
terraform -chdir="$IDP_TF_DIR" destroy -auto-approve -input=false ${NO_COLOR:+-no-color} || die "terraform destroy failed; fix the error and run this script again"

leftovers
