#!/bin/sh
# shellcheck shell=sh
# IDP-RemoveApp: take one app off this server: stop it in PM2, remove its Nginx
# route and delete /var/www/idp/<app>. Safe to re-run (nothing left = success).
# Runs as root via SSM. The platform takes a backup of the app's code and
# configuration before it calls this.
#
# Parameters (validated by SSM with allowedPattern, and again below):
#   AppName  ^[a-z][a-z0-9-]{1,18}[a-z0-9]$
set -eu

APP='{{ AppName }}'

APP_USER=idp
export HOME=/root
export PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin

log() { printf '[remove %s] %s\n' "$APP" "$*"; }
die() { log "ERROR: $*"; exit 1; }
matches() { printf '%s' "$1" | grep -Eq "$2"; }
as_app() { runuser -u "$APP_USER" -- env HOME=/home/$APP_USER PM2_HOME=/home/$APP_USER/.pm2 "$@"; }

matches "$APP" '^[a-z][a-z0-9-]{1,18}[a-z0-9]$' || die "bad AppName"

BASE=/var/www/idp/$APP
NGINX_FILE=/etc/nginx/default.d/idp-$APP.conf

# PM2 process (only if the host was bootstrapped and the process exists).
if id -u "$APP_USER" >/dev/null 2>&1 && command -v pm2 >/dev/null 2>&1; then
  if as_app pm2 describe "$APP" >/dev/null 2>&1; then
    as_app pm2 delete "$APP" >/dev/null
    as_app pm2 save >/dev/null
    log "stopped and removed from PM2"
  fi
fi

# Nginx route: remove, check the rest still parses, reload.
if [ -f "$NGINX_FILE" ]; then
  rm -f "$NGINX_FILE"
  if nginx -t -q 2>/dev/null; then
    systemctl reload nginx
    log "nginx route removed"
  else
    die "nginx config does not parse after removing the route; check the server"
  fi
fi

# Files: only the app's own folder, never anything else.
if [ -d "$BASE" ]; then
  rm -rf "${BASE:?}"
  log "deleted $BASE"
fi
log "done"
