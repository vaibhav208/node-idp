#!/usr/bin/env bash
# Check the toolchain, .env and AWS access before working on the IDP.
# Read-only: it changes nothing locally or in AWS. Never prints secret values.
#
# Usage (repo root):  bash scripts/verify-prereqs.sh [--offline]
#   --offline   skip the AWS and GitHub network checks
# Exit code: 0 = all good (warnings allowed), 1 = something must be fixed.
set -uo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

offline=0
case ${1:-} in
  --offline) offline=1 ;;
  -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
  '') ;;
  *) die "unknown option: $1 (see --help)" ;;
esac

# New shells get these from ~/.zshrc; make the check work in the same window too.
brew=$(brew_bin); [ -n "$brew" ] && eval "$("$brew" shellenv)"
have fnm && eval "$(fnm env --shell bash)" && fnm use --silent-if-unchanged "$(tr -d '[:space:]' <"$IDP_ROOT/.node-version")" >/dev/null 2>&1
[ -n "$brew" ] && PATH="$(brew --prefix)/opt/libpq/bin:$PATH"

# tool NAME MIN "VERSION COMMAND" [hint]: check presence and minimum version.
tool() {
  local name=$1 min=$2 cmd=$3 hint=${4:-installed by scripts/setup-mac.sh} out v
  if ! have "$name"; then fail "$name: not found ($hint)"; return; fi
  out=$(eval "$cmd" 2>&1 | head -n 3)
  v=$(first_version "$out")
  if [ -n "$min" ] && ! version_ge "${v:-0}" "$min"; then
    fail "$name ${v:-?}: need >= $min"
  else
    ok "$name ${v:-(version unknown)}"
  fi
}

# ---------------------------------------------------------------- tools
step "Tools"
tool git        ""                  "git --version"
tool jq         ""                  "jq --version"
tool node       "$IDP_NODE_MIN"     "node --version"
if have pnpm; then
  v=$(pnpm --version 2>/dev/null)
  if [ "$v" = "$IDP_PNPM_VERSION" ]; then ok "pnpm $v"; else fail "pnpm ${v:-?}: need exactly $IDP_PNPM_VERSION (corepack install --global pnpm@$IDP_PNPM_VERSION)"; fi
else
  fail "pnpm: not found (installed by scripts/setup-mac.sh through corepack)"
fi
tool terraform  "$IDP_TERRAFORM_MIN" "terraform version" "brew install hashicorp/tap/terraform"
if have aws; then
  v=$(aws --version 2>&1)
  case $v in aws-cli/2.*) ok "aws $(first_version "$v")" ;; *) fail "aws: need AWS CLI v2, found: ${v%% *}" ;; esac
else
  fail "aws: not found (brew install awscli)"
fi
tool session-manager-plugin "" "session-manager-plugin --version" "brew install --cask session-manager-plugin"
tool gh         ""                  "gh --version"
tool shellcheck ""                  "shellcheck --version"
tool actionlint ""                  "actionlint --version"
tool psql       ""                  "psql --version" "brew install libpq"
if have docker; then
  ok "docker $(first_version "$(docker --version 2>&1)")"
  if docker info >/dev/null 2>&1; then ok "Docker engine is running"; else warn "Docker engine isn't running: open Docker Desktop or OrbStack (needed from M1.1)"; fi
else
  fail "docker: not found (setup-mac.sh --docker docker-desktop|orbstack)"
fi

# ---------------------------------------------------------------- .env
step ".env"
if [ ! -f "$IDP_ENV_FILE" ]; then
  fail ".env not found (cp .env.example .env && nano .env)"
else
  if git -C "$IDP_ROOT" check-ignore -q "$IDP_ENV_FILE"; then ok ".env is git-ignored"; else fail ".env is NOT git-ignored: fix .gitignore before committing anything"; fi
  if git -C "$IDP_ROOT" ls-files --error-unmatch .env >/dev/null 2>&1; then fail ".env is tracked by git: git rm --cached .env"; fi
  perms=$(stat -c %a "$IDP_ENV_FILE" 2>/dev/null || stat -f %Lp "$IDP_ENV_FILE")
  if [ "$perms" = 600 ] || [ "$perms" = 400 ]; then ok ".env is readable only by you"; else warn ".env is readable by other users: chmod 600 .env"; fi

  # Keys in .env.example that are missing from .env entirely.
  missing=""
  for k in $(grep -oE '^[A-Z][A-Z0-9_]*=' "$IDP_ROOT/.env.example" | tr -d =); do
    grep -qE "^[[:space:]]*(export[[:space:]]+)?${k}[[:space:]]*=" "$IDP_ENV_FILE" || missing="$missing $k"
  done
  if [ -n "$missing" ]; then warn "keys from .env.example missing in .env:$missing"; fi

  prefix=$(env_get IDP_NAME_PREFIX)
  if [[ "$prefix" =~ ^[a-z0-9-]{3,12}$ ]]; then ok "IDP_NAME_PREFIX=$prefix"; else fail "IDP_NAME_PREFIX must be 3-12 chars of a-z 0-9 -"; fi

  acct=$(env_get AWS_ACCOUNT_ID)
  if [[ "$acct" =~ ^[0-9]{12}$ ]]; then ok "AWS_ACCOUNT_ID has 12 digits"; else fail "AWS_ACCOUNT_ID must be 12 digits"; fi
  region=$(env_get AWS_REGION)
  if [[ "$region" =~ ^[a-z]{2}(-[a-z]+)+-[0-9]$ ]]; then ok "AWS_REGION=$region"; else fail "AWS_REGION looks wrong: '${region}'"; fi

  method=$(env_get AWS_AUTH_METHOD)
  case $method in
    keys)
      ak=$(env_get AWS_ACCESS_KEY_ID)
      case $ak in
        AKIA*) ok "AWS_ACCESS_KEY_ID is a long-term IAM user key" ;;
        ASIA*) fail "AWS_ACCESS_KEY_ID is a temporary key (ASIA...); use an IAM user's access key" ;;
        '')    fail "AWS_ACCESS_KEY_ID is empty" ;;
        *)     fail "AWS_ACCESS_KEY_ID doesn't look like an access key" ;;
      esac
      if [ -n "$(env_get AWS_SECRET_ACCESS_KEY)" ]; then ok "AWS_SECRET_ACCESS_KEY is set"; else fail "AWS_SECRET_ACCESS_KEY is empty"; fi ;;
    profile)
      if [ -n "$(env_get AWS_PROFILE)" ]; then ok "AWS_AUTH_METHOD=profile ($(env_get AWS_PROFILE))"; else fail "AWS_PROFILE is empty"; fi ;;
    *) fail "AWS_AUTH_METHOD must be 'keys' or 'profile'" ;;
  esac

  for k in POSTGRES_PASSWORD SESSION_SECRET; do
    if [ -n "$(env_get "$k")" ]; then ok "$k is set"; else warn "$k is empty: run bash scripts/init-secrets.sh"; fi
  done
fi

# Exported shell variables win over .env in most tools (CLAUDE.md gotcha).
for v in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE AWS_REGION AWS_DEFAULT_REGION; do
  if [ -n "${!v:-}" ]; then warn "$v is exported in your shell and overrides .env in other tools: unset $v"; fi
done

# ---------------------------------------------------------------- AWS
if [ "$offline" = 1 ]; then
  step "AWS and GitHub: skipped (--offline)"
elif ! have aws || [ ! -f "$IDP_ENV_FILE" ]; then
  step "AWS: skipped (needs the AWS CLI and .env)"
else
  step "AWS access ($region)"
  if id=$(idp_aws sts get-caller-identity --output json 2>&1); then
    arn=$(printf '%s' "$id" | jq -r .Arn)
    got=$(printf '%s' "$id" | jq -r .Account)
    shown=$(printf '%s' "$arn" | sed -E 's/::[0-9]{12}:/::<account>:/')
    case $arn in
      *:root) fail "these are ROOT user keys. Create an IAM user and use its keys instead." ;;
      *) ok "credentials work: $shown" ;;
    esac
    if [ "$got" = "$acct" ]; then ok "account matches AWS_ACCOUNT_ID"; else fail "keys belong to a different account than AWS_ACCOUNT_ID"; fi

    if out=$(idp_aws ec2 describe-instances --max-items 1 --output json 2>&1); then
      ok "EC2 API answers ($(printf '%s' "$out" | jq '[.Reservations[].Instances[]] | length') instance(s) on the first page)"
    else
      case $out in
        *AuthFailure*|*Blocked*|*blocked*|*OptInRequired*)
          warn "EC2 refuses requests (account not activated or verified yet). Wait for AWS's 'account ready' email; after 24 h open a free Account and billing support case." ;;
        *) fail "EC2 check failed: $(printf '%s' "$out" | tail -n 1)" ;;
      esac
    fi
  else
    fail "AWS credentials rejected: $(printf '%s' "$id" | tail -n 1)"
  fi

  step "GitHub CLI"
  if have gh && gh auth status >/dev/null 2>&1; then
    ok "gh is logged in as $(gh api user --jq .login 2>/dev/null || echo '?')"
  else
    warn "gh is not logged in: gh auth login (GitHub.com, HTTPS, web browser)"
  fi
fi

# ---------------------------------------------------------------- summary
step "Summary"
if [ "$IDP_FAILS" -gt 0 ]; then
  printf '  %s%d problem(s)%s, %d warning(s). Fix the ✘ lines and run again.\n' "$_c_red" "$IDP_FAILS" "$_c_off" "$IDP_WARNS"
  exit 1
fi
printf '  %sAll required checks passed%s, %d warning(s).\n' "$_c_grn" "$_c_off" "$IDP_WARNS"
