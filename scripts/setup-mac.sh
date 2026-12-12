#!/usr/bin/env bash
# Install the IDP toolchain on macOS with Homebrew and write the AWS CLI
# profile from .env. Safe to run again: it skips what is already done.
#
# Usage (repo root):  bash scripts/setup-mac.sh [--docker docker-desktop|orbstack|none] [--no-aws-profile]
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

docker_choice=docker-desktop
write_profile=1
while [ $# -gt 0 ]; do
  case $1 in
    --docker) docker_choice=${2:-}; shift 2 ;;
    --docker=*) docker_choice=${1#*=}; shift ;;
    --no-aws-profile) write_profile=0; shift ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
case $docker_choice in docker-desktop|orbstack|none) ;; *) die "--docker must be docker-desktop, orbstack or none" ;; esac

[ "$(uname -s)" = Darwin ] || die "this script is for macOS. On Linux, install the tools in scripts/Brewfile with your package manager."

# ---------------------------------------------------------------- Homebrew
step "Homebrew"
brew=$(brew_bin)
if [ -z "$brew" ]; then
  info "Homebrew is not installed. It needs your Mac password, so install it yourself:"
  # shellcheck disable=SC2016 # printed literally for the user to copy
  info '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
  info "Then run this script again."
  exit 1
fi
eval "$("$brew" shellenv)"
ok "Homebrew $(brew --version | head -n 1 | awk '{print $2}') at $(brew --prefix)"

# Login shells (new Terminal windows) need brew on PATH.
if ! grep -qs 'brew shellenv' "$HOME/.zprofile"; then
  # shellcheck disable=SC2016 # written literally into ~/.zprofile
  printf '\n# Homebrew (added by IDP scripts/setup-mac.sh)\neval "$(%s shellenv)"\n' "$brew" >>"$HOME/.zprofile"
  ok "added Homebrew to ~/.zprofile"
fi

# ---------------------------------------------------------------- packages
step "Homebrew packages (scripts/Brewfile)"
info "Casks such as session-manager-plugin may ask for your Mac password."
# Newer Homebrew refuses formulae from non-official taps until trusted.
# Trust only the one formula we need, not the whole HashiCorp tap.
if brew help trust >/dev/null 2>&1; then
  brew tap hashicorp/tap >/dev/null
  brew trust --formula hashicorp/tap/terraform
  ok "trusted hashicorp/tap/terraform"
fi
brew bundle --file="$IDP_ROOT/scripts/Brewfile"
ok "Brewfile installed"

step "Docker ($docker_choice)"
if have docker || [ -d /Applications/Docker.app ] || [ -d /Applications/OrbStack.app ]; then
  ok "Docker is already installed; leaving it as it is"
else
  case $docker_choice in
    docker-desktop) brew install --cask docker-desktop; ok "Docker Desktop installed. Open it once from Applications to finish setup." ;;
    orbstack)       brew install --cask orbstack;       ok "OrbStack installed. Open it once from Applications to finish setup." ;;
    none)           warn "skipped. Install Docker Desktop or OrbStack before M1.1 (local Postgres)." ;;
  esac
fi

# ---------------------------------------------------------------- shell setup
step "Shell setup (~/.zshrc)"
libpq_bin="$(brew --prefix)/opt/libpq/bin"
marker_begin='# >>> IDP setup-mac >>>'
if grep -qsF "$marker_begin" "$HOME/.zshrc"; then
  ok "the IDP block is already in ~/.zshrc"
else
  # shellcheck disable=SC2016 # lines are written literally into ~/.zshrc
  {
    printf '\n%s\n' "$marker_begin"
    printf '%s\n' 'eval "$(fnm env --use-on-cd --version-file-strategy=recursive --shell zsh)"'
    printf 'export PATH="%s:$PATH"\n' "$libpq_bin"
    printf '%s\n' '# <<< IDP setup-mac <<<'
  } >>"$HOME/.zshrc"
  ok "added fnm (Node) and psql to ~/.zshrc"
fi

# ---------------------------------------------------------------- Node + pnpm
step "Node.js (from .node-version) and pnpm $IDP_PNPM_VERSION"
eval "$(fnm env --shell bash)"
node_major=$(tr -d '[:space:]' <"$IDP_ROOT/.node-version")
fnm install "$node_major"
fnm default "$node_major"
fnm use "$node_major" >/dev/null
node_v=$(node --version)
version_ge "${node_v#v}" "$IDP_NODE_MIN" || die "Node $node_v is older than $IDP_NODE_MIN"
ok "Node $node_v (default)"

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if have corepack; then
  corepack enable pnpm
  corepack install --global "pnpm@$IDP_PNPM_VERSION"
else
  npm install --global "pnpm@$IDP_PNPM_VERSION"
fi
ok "pnpm $(pnpm --version)"

# ---------------------------------------------------------------- AWS profile
step "AWS CLI profile from .env"
if [ "$write_profile" = 0 ]; then
  info "skipped (--no-aws-profile)"
elif [ ! -f "$IDP_ENV_FILE" ]; then
  warn ".env not found; skipped. Run: cp .env.example .env, fill it in, then run this script again."
elif [ "$(env_get AWS_AUTH_METHOD)" != keys ]; then
  info "AWS_AUTH_METHOD is not 'keys'; using your existing profile '$(env_get AWS_PROFILE)'."
else
  profile=$(env_get AWS_PROFILE); profile=${profile:-idp}
  region=$(env_get AWS_REGION)
  if [ -z "$(env_get AWS_ACCESS_KEY_ID)" ] || [ -z "$(env_get AWS_SECRET_ACCESS_KEY)" ]; then
    die "AWS_ACCESS_KEY_ID or AWS_SECRET_ACCESS_KEY is empty in .env"
  fi
  [ -n "$region" ] || die "AWS_REGION is empty in .env"
  case $profile in *[!A-Za-z0-9_.-]*) die "AWS_PROFILE may contain only letters, digits, _ . -" ;; esac

  umask 077
  mkdir -p "$HOME/.aws"
  chmod 700 "$HOME/.aws"

  # replace_section FILE HEADER BODY: drop [HEADER] from FILE and append it with BODY.
  # The body is written with printf (a shell builtin), so keys never reach argv.
  replace_section() {
    local file=$1 header=$2 body=$3 tmp
    touch "$file"
    tmp=$(mktemp "$file.XXXXXX")
    awk -v h="[$header]" '/^[[:space:]]*\[/ { skip = ($0 == h) } !skip' "$file" >"$tmp"
    printf '\n[%s]\n%s\n' "$header" "$body" >>"$tmp"
    chmod 600 "$tmp"
    mv "$tmp" "$file"
  }
  replace_section "$HOME/.aws/credentials" "$profile" \
    "aws_access_key_id = $(env_get AWS_ACCESS_KEY_ID)
aws_secret_access_key = $(env_get AWS_SECRET_ACCESS_KEY)"
  replace_section "$HOME/.aws/config" "profile $profile" \
    "region = $region
output = json"
  ok "wrote profile '$profile' (region $region) to ~/.aws/credentials and ~/.aws/config"
fi

# ---------------------------------------------------------------- done
step "Done"
info "Next, in a NEW Terminal window (so PATH changes apply), from the repo root:"
info "  1. gh auth login                     # GitHub.com, HTTPS, web browser; don't share the code"
info "  2. open Docker (or OrbStack) once from Applications"
info "  3. bash scripts/init-secrets.sh      # fills empty generated secrets in .env"
info "  4. bash scripts/verify-prereqs.sh"
