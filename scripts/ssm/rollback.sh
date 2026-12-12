#!/bin/sh
# shellcheck shell=sh
# IDP-Rollback: point an app back at an earlier release on this server and
# reload it (D18: rollback = switch the current symlink). Runs as root via SSM.
#
# Parameters (validated by SSM with allowedPattern, and again below):
#   AppName  ^[a-z][a-z0-9-]{1,18}[a-z0-9]$
#   ToSha    a release id on this server, or "previous" (the last release
#            before the current one in shared/releases.log)
set -eu

APP='{{ AppName }}'
TO='{{ ToSha }}'

APP_USER=idp
export HOME=/root
export PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin

log() { printf '[rollback %s] %s\n' "$APP" "$*"; }
die() { log "ERROR: $*"; exit 1; }
matches() { printf '%s' "$1" | grep -Eq "$2"; }
as_app() { runuser -u "$APP_USER" -- env HOME=/home/$APP_USER PM2_HOME=/home/$APP_USER/.pm2 "$@"; }

matches "$APP" '^[a-z][a-z0-9-]{1,18}[a-z0-9]$' || die "bad AppName"
matches "$TO" '^([0-9a-f]{7,64}|previous)$' || die "bad ToSha"

BASE=/var/www/idp/$APP
[ -L "$BASE/current" ] || die "app $APP is not deployed on this server"
cur=$(basename "$(readlink "$BASE/current")")

if [ "$TO" = previous ]; then
  # Newest logged release that differs from current and still exists.
  TO=$(awk '{print $2}' "$BASE/shared/releases.log" 2>/dev/null | sed '1!G;h;$!d' | while read -r sha; do
    if [ "$sha" != "$cur" ] && [ -d "$BASE/releases/$sha" ]; then echo "$sha"; break; fi
  done)
  [ -n "$TO" ] || die "no earlier release on this server"
fi
[ -d "$BASE/releases/$TO" ] || die "release $TO is not on this server; available: $(find "$BASE/releases" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%f ' )"
[ "$TO" != "$cur" ] || die "$TO is already current"

log "switching current: $cur -> $TO"
ln -sfn "releases/$TO" "$BASE/current.new"
mv -fT "$BASE/current.new" "$BASE/current"
as_app pm2 startOrReload "$BASE/shared/ecosystem.config.cjs" --update-env >/dev/null
as_app pm2 save >/dev/null
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $TO rollback-from-$cur" >>"$BASE/shared/releases.log"

port=$(sed -n "s/.*PORT: '\([0-9]*\)'.*/\1/p" "$BASE/shared/ecosystem.config.cjs")
i=0
while [ $i -lt 30 ]; do
  code=$(curl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:$port/" || true)
  case $code in 000|5*) ;; *) log "done: $TO is live (was $cur)"; exit 0 ;; esac
  i=$((i + 1)); sleep 1
done
die "release $TO does not answer on port $port"
