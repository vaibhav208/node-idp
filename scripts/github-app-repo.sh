#!/usr/bin/env bash
# Prepare an app repo in GITHUB_ORG for IDP deploys (M0.4c; the platform does
# this through its GitHub App in Phase 2). Safe to re-run.
#
#   1. creates <org>/<repo> (public) if it doesn't exist
#   2. sets the repo's OIDC subject template: use_default=false, keys
#      repo, context, job_workflow_ref (D19; org templates are not inherited)
#   3. creates the GitHub environment <env>
#   4. sets repo variables IDP_AWS_REGION, IDP_ARTIFACTS_BUCKET,
#      IDP_DOCUMENT_PREFIX and, with --role-arn, IDP_DEPLOY_ROLE_ARN_<ENV>
#   5. prints the org and repo IDs (inputs of the app-deploy-access stack)
#
# Usage (repo root):
#   bash scripts/github-app-repo.sh -r <repo> -e <env> [--role-arn <arn>]
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

repo='' env_name='' role_arn=''
while [ $# -gt 0 ]; do
  case $1 in
    -r) repo=${2:-}; shift 2 ;;
    -e) env_name=${2:-}; shift 2 ;;
    --role-arn) role_arn=${2:-}; shift 2 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
[[ $repo =~ ^[a-z0-9][a-z0-9._-]{0,99}$ ]] || die "-r: repo name"
[[ $env_name =~ ^[a-z][a-z0-9-]{1,14}$ ]] || die "-e: environment name, e.g. dev"
[ -z "$role_arn" ] || [[ $role_arn =~ ^arn:aws:iam::[0-9]{12}:role/idp/apps/[A-Za-z0-9+=,.@_-]+$ ]] || die "--role-arn must be a /idp/apps/ role ARN"

require_env_file
have gh || die "gh not found"
tf_applied || die "the root stack isn't applied yet"
org=$(env_get GITHUB_ORG)
[ -n "$org" ] || die "GITHUB_ORG is empty in .env"
full="$org/$repo"

step "Repository $full"
if gh api "repos/$full" >/dev/null 2>&1; then
  ok "exists"
else
  gh repo create "$full" --public --description "App deployed by the IDP" >/dev/null
  ok "created (public)"
fi

step "OIDC subject template (D19)"
gh api -X PUT "repos/$full/actions/oidc/customization/sub" --input - >/dev/null <<'EOF'
{"use_default": false, "include_claim_keys": ["repo", "context", "job_workflow_ref"]}
EOF
ok "$(gh api "repos/$full/actions/oidc/customization/sub" --jq '"use_default=\(.use_default) keys=\(.include_claim_keys | join(","))"')"

step "Environment $env_name"
gh api -X PUT "repos/$full/environments/$env_name" >/dev/null
ok "ready"

step "Repository variables"
upper_env=$(tr 'a-z-' 'A-Z_' <<<"$env_name")
set_var() { gh variable set "$1" -R "$full" --body "$2" >/dev/null; ok "$1"; }
set_var IDP_AWS_REGION "$(tf_out region)"
set_var IDP_ARTIFACTS_BUCKET "$(tf_out artifacts_bucket)"
set_var IDP_DOCUMENT_PREFIX "$(tf_out document_prefix)"
if [ -n "$role_arn" ]; then set_var "IDP_DEPLOY_ROLE_ARN_$upper_env" "$role_arn"; else info "IDP_DEPLOY_ROLE_ARN_$upper_env: pass --role-arn once the app-deploy-access stack exists"; fi

step "IDs for the app-deploy-access stack"
printf '  github_org_id  = %s\n  github_repo_id = %s\n' "$(gh api "orgs/$org" --jq .id)" "$(gh api "repos/$full" --jq .id)"
