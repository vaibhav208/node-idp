# shellcheck shell=bash disable=SC2034 # variables here are used by the scripts that source this file
# Shared helpers for scripts/*.sh. Source it; don't run it.
# Must work with macOS's bash 3.2 and GNU bash 5, and with BSD and GNU tools.

IDP_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IDP_ENV_FILE="${IDP_ENV_FILE:-$IDP_ROOT/.env}"

# Pinned versions (keep in sync with CLAUDE.md and, from M1.1, package.json).
IDP_NODE_MIN="22.13.0"
IDP_PNPM_VERSION="12.22.0"
IDP_TERRAFORM_MIN="1.10.0"

# ---------------------------------------------------------------- output
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  _c_red=$'\033[31m' _c_grn=$'\033[32m' _c_ylw=$'\033[33m' _c_blu=$'\033[34m' _c_off=$'\033[0m'
else
  _c_red='' _c_grn='' _c_ylw='' _c_blu='' _c_off=''
fi
IDP_FAILS=0
IDP_WARNS=0
step() { printf '\n%s==> %s%s\n' "$_c_blu" "$*" "$_c_off"; }
info() { printf '    %s\n' "$*"; }
ok()   { printf '  %s✔%s %s\n' "$_c_grn" "$_c_off" "$*"; }
warn() { printf '  %s!%s %s\n' "$_c_ylw" "$_c_off" "$*"; IDP_WARNS=$((IDP_WARNS + 1)); }
fail() { printf '  %s✘%s %s\n' "$_c_red" "$_c_off" "$*"; IDP_FAILS=$((IDP_FAILS + 1)); }
die()  { printf '%sError:%s %s\n' "$_c_red" "$_c_off" "$*" >&2; exit 1; }

have() { command -v "$1" >/dev/null 2>&1; }

# ---------------------------------------------------------------- .env
# env_get KEY [FILE]: print KEY's value from .env without exporting anything.
# Same rules as terraform/config.tf: optional `export `, surrounding quotes,
# CRLF line endings, and ` # comment` after unquoted values. The last
# occurrence wins. Prints nothing when the key is missing or empty.
env_get() {
  local key=$1 file=${2:-$IDP_ENV_FILE} line val
  [ -f "$file" ] || return 0
  line=$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=" "$file" | tail -n 1) || return 0
  val=${line#*=}
  val=${val%$'\r'}
  val=${val#"${val%%[![:space:]]*}"}
  case $val in
    \"*) val=${val#\"}; val=${val%%\"*} ;;
    \'*) val=${val#\'}; val=${val%%\'*} ;;
    \#*) val='' ;;
    *)   val=${val%%[[:space:]]#*}; val=${val%"${val##*[![:space:]]}"} ;;
  esac
  printf '%s' "$val"
}

# env_fill KEY VALUE: give KEY that value in .env if it is unset or empty (never overwrites).
# Pure bash (no sed/awk), so the value never appears in a process's argv. Keeps CRLF and
# comments, appends the key if the file has none, and leaves the file at mode 600.
env_fill() {
  local key=$1 value=$2 tmp line cr name rest
  [ -z "$(env_get "$key")" ] || return 0
  if grep -qE "^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=" "$IDP_ENV_FILE"; then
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
  else
    if [ -s "$IDP_ENV_FILE" ] && [ -n "$(tail -c 1 "$IDP_ENV_FILE")" ]; then printf '\n' >>"$IDP_ENV_FILE"; fi
    printf '%s=%s\n' "$key" "$value" >>"$IDP_ENV_FILE"
  fi
  chmod 600 "$IDP_ENV_FILE"
  [ -n "$(env_get "$key")" ] || die "could not set $key in .env"
}

require_env_file() {
  [ -f "$IDP_ENV_FILE" ] || die "$IDP_ENV_FILE not found. Run: cp .env.example .env && nano .env"
}

# ---------------------------------------------------------------- versions
# version_ge HAVE WANT: true if HAVE >= WANT (numeric, up to 3 parts).
version_ge() {
  local IFS=. i a b
  local -a h w
  read -r -a h <<<"${1%%[-+ ]*}"
  read -r -a w <<<"$2"
  for i in 0 1 2; do
    a=${h[i]:-0}; b=${w[i]:-0}
    a=${a%%[!0-9]*}; b=${b%%[!0-9]*}
    if ((10#${a:-0} > 10#${b:-0})); then return 0; fi
    if ((10#${a:-0} < 10#${b:-0})); then return 1; fi
  done
  return 0
}

# first_version "text": first x.y[.z] number in the text.
first_version() { printf '%s\n' "$1" | grep -oE '[0-9]+\.[0-9]+(\.[0-9]+)?' | head -n 1; }

# ---------------------------------------------------------------- AWS
# idp_aws_env: export the AWS settings .env selects into the CURRENT shell.
# Call it only inside a subshell: ( idp_aws_env; terraform ... ).
idp_aws_env() {
  local method region
  method=$(env_get AWS_AUTH_METHOD)
  region=$(env_get AWS_REGION)
  unset AWS_SESSION_TOKEN AWS_SECURITY_TOKEN AWS_DEFAULT_PROFILE
  export AWS_REGION="$region" AWS_DEFAULT_REGION="$region" AWS_PAGER=""
  if [ "${method:-keys}" = role ]; then
    # On the platform host: the instance role provides the credentials.
    unset AWS_PROFILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
  elif [ "${method:-keys}" = keys ]; then
    unset AWS_PROFILE
    AWS_ACCESS_KEY_ID=$(env_get AWS_ACCESS_KEY_ID)
    AWS_SECRET_ACCESS_KEY=$(env_get AWS_SECRET_ACCESS_KEY)
    export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
  else
    unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
    AWS_PROFILE=$(env_get AWS_PROFILE)
    export AWS_PROFILE
  fi
}

# idp_aws ARGS...: run the AWS CLI with the credentials .env selects.
# Keys are exported inside a subshell only, so they never appear in argv,
# in the caller's environment or in output.
idp_aws() {
  ( idp_aws_env; aws "$@" )
}

# ---------------------------------------------------------------- Terraform root
IDP_TF_DIR="$IDP_ROOT/terraform"

# tf_applied: true if the root stack has local state with resources in it.
tf_applied() {
  # On the platform host there is no local state: the root outputs were copied there.
  [ -s "$IDP_TF_DIR/.outputs.json" ] && return 0
  [ -s "$IDP_TF_DIR/terraform.tfstate" ] &&
    [ "$(jq '.resources | length' "$IDP_TF_DIR/terraform.tfstate" 2>/dev/null || echo 0)" -gt 0 ]
}

# tf_out NAME: one root output as plain text ("" when missing or null).
# Reads local state only; needs no AWS credentials.
tf_out() {
  if [ -s "$IDP_TF_DIR/.outputs.json" ]; then
    jq -r --arg k "$1" '.[$k] | if type == "array" then join(" ") elif . == null then "" else tostring end' "$IDP_TF_DIR/.outputs.json" 2>/dev/null
    return
  fi
  terraform -chdir="$IDP_TF_DIR" output -json "$1" 2>/dev/null | jq -r 'if type == "array" then join(" ") elif . == null then "" else tostring end' 2>/dev/null
}

# Find Homebrew even when it isn't on PATH yet (fresh install, new shell).
brew_bin() {
  if have brew; then command -v brew
  elif [ -x /opt/homebrew/bin/brew ]; then echo /opt/homebrew/bin/brew
  elif [ -x /usr/local/bin/brew ]; then echo /usr/local/bin/brew
  fi
}
