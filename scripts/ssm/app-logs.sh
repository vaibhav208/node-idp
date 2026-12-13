#!/bin/sh
# shellcheck shell=sh
# IDP-AppLogs: print the last lines of an app's PM2 logs (output + errors).
# Read-only. Runs as root via SSM. PM2 writes shared/logs/out.log and error.log
# (see the ecosystem file written by IDP-DeployRelease).
#
# Parameters (validated by SSM with allowedPattern, and again below):
#   AppName  ^[a-z][a-z0-9-]{1,18}[a-z0-9]$
#   Lines    number of lines per stream, 10-500
set -eu

APP='{{ AppName }}'
LINES='{{ Lines }}'

export PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin

log() { printf '[logs %s] %s\n' "$APP" "$*"; }
die() { log "ERROR: $*"; exit 1; }
matches() { printf '%s' "$1" | grep -Eq "$2"; }

matches "$APP" '^[a-z][a-z0-9-]{1,18}[a-z0-9]$' || die "bad AppName"
matches "$LINES" '^[1-9][0-9]{1,2}$' || die "bad Lines"
[ "$LINES" -ge 10 ] && [ "$LINES" -le 500 ] || die "Lines must be 10-500"

LOGDIR=/var/www/idp/$APP/shared/logs
shown=0
for kind in out error; do
  f="$LOGDIR/$kind.log"
  if [ -f "$f" ]; then
    printf '===== %s (%s) =====\n' "$APP" "$kind"
    tail -n "$LINES" "$f"
    shown=1
  fi
done
[ "$shown" = 1 ] || log "no log files yet for $APP"
