#!/usr/bin/env bash
# Delete ALL shared AWS infrastructure created by terraform/ (M0.3), then
# check that nothing tagged with this IDP is left behind.
#
# Usage (repo root):
#   bash scripts/teardown.sh --plan    show what would be deleted (changes nothing)
#   bash scripts/teardown.sh           delete everything (asks you to type the account ID)
#   bash scripts/teardown.sh --check   only look for leftovers (changes nothing)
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
case ${1:-} in
  --plan) mode=plan ;;
  --check) mode=check ;;
  -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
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

# leftovers: list anything still tagged idp:project=<prefix>, plus IAM roles
# under /idp/ (IAM isn't always in the regional tagging API).
leftovers() {
  local arns roles n=0
  step "Leftover check (tag idp:project=$prefix, IAM path /idp/)"
  arns=$(idp_aws resourcegroupstaggingapi get-resources --tag-filters "Key=idp:project,Values=$prefix" \
    --query 'ResourceTagMappingList[].ResourceARN' --output text 2>/dev/null | tr '\t' '\n' | sed '/^$/d')
  # Terminated instances keep their tags for about an hour; they cost nothing.
  if [ -n "$arns" ]; then
    while IFS= read -r arn; do
      case $arn in
        arn:aws:ec2:*:instance/*)
          s=$(idp_aws ec2 describe-instances --instance-ids "${arn##*/}" --query 'Reservations[0].Instances[0].State.Name' --output text 2>/dev/null)
          [ "$s" = terminated ] && continue ;;
      esac
      fail "still exists: $arn"; n=$((n + 1))
    done <<<"$arns"
  fi
  roles=$(idp_aws iam list-roles --path-prefix /idp/ --query 'Roles[].RoleName' --output text 2>/dev/null | tr '\t' '\n' | sed '/^$/d')
  if [ -n "$roles" ]; then
    while IFS= read -r r; do fail "IAM role still exists: $r"; n=$((n + 1)); done <<<"$roles"
  fi
  if [ "$n" -eq 0 ]; then
    ok "nothing left in account $account ($region)"
  else
    info "The tagging API can lag a few minutes after a destroy. Re-check with: bash scripts/teardown.sh --check"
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
  terraform -chdir="$IDP_TF_DIR" plan -destroy -input=false
  exit $?
fi

# ---------------------------------------------------------------- confirm
step "This deletes, in account $account ($region), everything Terraform created for '$prefix':"
info "S3 buckets $(tf_out state_bucket) and $(tf_out artifacts_bucket) WITH their contents,"
info "the VPC and NAT ($(tf_out nat_mode)), IAM roles, the permissions boundary, the GitHub OIDC provider,"
info "the SSM Documents and the budget. It cannot be undone (terraform apply recreates it empty)."
printf '\n  Type the account ID to continue: '
read -r answer
[ "$answer" = "$account" ] || die "not confirmed; nothing was deleted"

step "terraform destroy"
terraform -chdir="$IDP_TF_DIR" destroy -auto-approve -input=false || die "terraform destroy failed; fix the error and run this script again"

leftovers
