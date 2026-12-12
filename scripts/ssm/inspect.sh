#!/bin/sh
# shellcheck shell=sh
# IDP-Inspect: read-only report of a node host. Runs on the server through
# SSM (terraform/modules/ssm_documents turns this file into the document).
# POSIX sh, takes no parameters, changes nothing.
set -u

section() { printf '\n== %s\n' "$1"; }
version_of() {
  if command -v "$1" >/dev/null 2>&1; then
    printf '%-8s %s\n' "$1" "$("$@" 2>&1 | head -n 1)"
  else
    printf '%-8s %s\n' "$1" "not installed"
  fi
}

section "host"
printf 'hostname %s\n' "$(hostname)"
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release && printf 'os       %s\n' "${PRETTY_NAME:-unknown}"
fi
printf 'kernel   %s\n' "$(uname -r)"
printf 'arch     %s\n' "$(uname -m)"
printf 'uptime   %s\n' "$(uptime)"

section "resources"
df -h / 2>/dev/null
free -m 2>/dev/null

section "runtime"
version_of node --version
version_of pm2 --version
version_of nginx -v

section "services"
for s in nginx amazon-ssm-agent; do
  printf '%-18s %s\n' "$s" "$(systemctl is-active "$s" 2>/dev/null || true)"
done

section "releases (/var/www/idp)"
if [ -d /var/www/idp ]; then
  for app in /var/www/idp/*/; do
    [ -d "$app" ] || continue
    current=$(readlink "${app}current" 2>/dev/null || echo none)
    printf '%-24s current -> %s\n' "$(basename "$app")" "$current"
  done
else
  echo "not bootstrapped yet (no /var/www/idp)"
fi
exit 0
