#!/usr/bin/env bash
# Run Terraform for one instance of a per-server / per-app stack (D28).
# Each instance has its own S3 state (stacks/<stack>/<name>.tfstate, native
# locking) and its own working dir, so many servers share one stack's code.
#
# Usage (repo root):
#   bash scripts/tf.sh <plan|apply|destroy|output|show|state> -s <stack> -i <name> [-- terraform args]
#
#   -s  stack folder under terraform/per-server/ (e.g. ec2-node-host)
#   -i  instance name (e.g. web-1); also passed as var.name
# Inputs: terraform/per-server/<stack>/instances/<name>.tfvars.json is used
# automatically when it exists (git-ignored; the platform generates these).
# Extra args go to terraform after "--", e.g. -var-file=examples/x.tfvars.json
# or -out=web-1.tfplan; `apply ... -- web-1.tfplan` applies a saved plan.
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

usage() { sed -n '2,14p' "$0"; exit "${1:-0}"; }

[ $# -ge 1 ] || usage 1
cmd=$1; shift
case $cmd in
  plan|apply|destroy|output|show|state) ;;
  -h|--help) usage ;;
  *) die "unknown command: $cmd (see --help)" ;;
esac

stack='' name=''
while [ $# -gt 0 ]; do
  case $1 in
    -s) stack=${2:-}; shift 2 ;;
    -i) name=${2:-}; shift 2 ;;
    --) shift; break ;;
    -h|--help) usage ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
if [ -z "$stack" ] || [ -z "$name" ]; then die "need -s <stack> and -i <name> (see --help)"; fi
[[ $stack =~ ^[a-z0-9-]+$ ]] || die "invalid stack name: $stack"
[[ $name =~ ^[a-z][a-z0-9-]{1,30}[a-z0-9]$ ]] || die "invalid instance name '$name': 3-32 of a-z 0-9 -, starting with a letter"

dir="$IDP_TF_DIR/per-server/$stack"
[ -f "$dir/main.tf" ] || die "no stack at terraform/per-server/$stack"

require_env_file
tf_applied || die "the root stack isn't applied yet (cd terraform && terraform apply)"
bucket=$(tf_out state_bucket)
region=$(tf_out region)
account=$(tf_out account_id)
prefix=$(tf_out name_prefix)
document_prefix=$(tf_out document_prefix)

# Instance inputs, unless a saved plan is being applied (it already has them).
var_args=()
saved_plan=0
if [ "$cmd" = apply ]; then
  # `apply <file>.tfplan` (not `-out=...`): the saved plan already holds the inputs.
  for a in "$@"; do case $a in -*) ;; *.tfplan) saved_plan=1 ;; esac; done
fi
tfvars="$dir/instances/$name.tfvars.json"
if [ -f "$tfvars" ] && [ "$saved_plan" -eq 0 ] && [[ $cmd =~ ^(plan|apply|destroy)$ ]]; then
  var_args=(-var-file="instances/$name.tfvars.json")
fi

(
  idp_aws_env
  export TF_DATA_DIR="$dir/.terraform-instances/$name"
  export TF_VAR_prefix="$prefix" TF_VAR_account_id="$account" TF_VAR_region="$region" TF_VAR_name="$name"
  # Non-secret settings some stacks declare (unused TF_VAR_* are ignored).
  TF_VAR_document_prefix="$document_prefix"
  TF_VAR_github_org=$(env_get GITHUB_ORG)
  TF_VAR_github_platform_repo=$(env_get GITHUB_PLATFORM_REPO)
  export TF_VAR_document_prefix TF_VAR_github_org TF_VAR_github_platform_repo
  export TF_IN_AUTOMATION=1

  if ! init_out=$(terraform -chdir="$dir" init -input=false -reconfigure \
    -backend-config="bucket=$bucket" \
    -backend-config="key=stacks/$stack/$name.tfstate" \
    -backend-config="region=$region" \
    -backend-config="use_lockfile=true" \
    -backend-config="encrypt=true" 2>&1); then
    printf '%s\n' "$init_out" >&2
    die "terraform init failed for $stack/$name"
  fi

  printf '%s==> %s %s/%s%s (state s3://%s/stacks/%s/%s.tfstate)\n' "$_c_blu" "$cmd" "$stack" "$name" "$_c_off" "$bucket" "$stack" "$name"
  terraform -chdir="$dir" "$cmd" ${var_args[@]+"${var_args[@]}"} "$@"

  # After a destroy that left nothing behind, remove the instance's state file
  # (older versions stay in the versioned bucket) and its working dir, so
  # scripts/teardown.sh no longer counts it as a live stack.
  if [ "$cmd" = destroy ] && [ -z "$(terraform -chdir="$dir" state list 2>/dev/null)" ]; then
    aws s3 rm --only-show-errors "s3://$bucket/stacks/$stack/$name.tfstate"
    rm -rf "$TF_DATA_DIR"
    printf '  state stacks/%s/%s.tfstate removed (stack is empty)\n' "$stack" "$name"
  fi
)
