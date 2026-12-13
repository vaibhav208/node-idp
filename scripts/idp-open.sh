#!/usr/bin/env bash
# Open the hosted platform on this machine through an SSM port-forward (D36).
# The host has no public address: the tunnel is the only way in, and it needs your AWS credentials.
#
#   bash scripts/idp-open.sh             UI on IDP_PUBLIC_URL's port (default http://127.0.0.1:5173)
#   bash scripts/idp-open.sh --grafana   Grafana on http://127.0.0.1:3001/grafana/
#
# Stop any local `pnpm dev:web` first (same port). Ctrl-C closes the tunnel.
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

remote=8080 local_port='' label=UI
case ${1:-} in
  --grafana) remote=3001; local_port=3001; label="Grafana (open /grafana/)" ;;
  -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
  '') ;;
  *) die "unknown option: $1" ;;
esac
require_env_file
have session-manager-plugin || die "session-manager-plugin not found: brew install --cask session-manager-plugin"
instance=$(tf_out platform_instance_id)
[ -n "$instance" ] || die "no platform host (terraform apply, or bash scripts/idp-up.sh)"
if [ -z "$local_port" ]; then
  url=$(env_get IDP_PUBLIC_URL); url=${url:-http://127.0.0.1:5173}
  local_port=${url##*:}; local_port=${local_port%%/*}
fi
[[ $local_port =~ ^[0-9]{2,5}$ ]] || die "could not work out the local port"
if lsof -nP -iTCP:"$local_port" -sTCP:LISTEN >/dev/null 2>&1; then
  die "port $local_port is in use on this machine (a local dev server?). Stop it, then run this again."
fi
ok "$label: http://127.0.0.1:$local_port  (Ctrl-C to close)"
idp_aws ssm start-session --target "$instance" --document-name AWS-StartPortForwardingSession \
  --parameters "{\"portNumber\":[\"$remote\"],\"localPortNumber\":[\"$local_port\"]}"
