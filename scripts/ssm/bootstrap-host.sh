#!/bin/sh
# shellcheck shell=sh
# IDP-BootstrapHost: prepare an Amazon Linux 2023 node host for many apps
# (D29). Runs as root through SSM; terraform/modules/ssm_documents turns this
# file into the document. Safe to run again: every step checks first.
#
# Parameter (validated by SSM with allowedPattern before substitution):
#   NodeMajor  22 | 24 | 26
#
# Result:
#   Node.js <major> from nodejs.org (SHA-256 verified) in /opt, linked in /usr/local/bin
#   PM2 (pinned) running as the system user "idp" via systemd (pm2-idp.service)
#   Nginx with /idp-health; each app adds /etc/nginx/default.d/idp-<app>.conf (D23, D29)
#   /var/www/idp/<app>/{releases,shared,current} layout root, owned by idp
#   1 GB swap on hosts with less than 2 GB RAM
set -eu

NODE_MAJOR='{{ NodeMajor }}'
PM2_VERSION=7.1.4
APP_USER=idp
APP_HOME=/home/idp
APP_ROOT=/var/www/idp

export HOME=/root
export NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
export PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin

log() { printf '[bootstrap] %s\n' "$*"; }

case $NODE_MAJOR in
  22|24|26) ;;
  *) log "NodeMajor must be 22, 24 or 26"; exit 2 ;;
esac

# ---------------------------------------------------------------- packages
log "packages: nginx tar xz"
dnf install -y -q nginx tar xz >/dev/null

# ---------------------------------------------------------------- swap
mem_mb=$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)
if [ "$mem_mb" -lt 2048 ] && [ -z "$(swapon --noheadings 2>/dev/null)" ]; then
  log "swap: adding 1 GB (${mem_mb} MB RAM)"
  if [ ! -f /swapfile ]; then
    dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap defaults 0 0' >>/etc/fstab
fi

# ---------------------------------------------------------------- Node.js
case $(uname -m) in
  x86_64) narch=x64 ;;
  aarch64) narch=arm64 ;;
  *) log "unsupported architecture $(uname -m)"; exit 2 ;;
esac
current=$(node --version 2>/dev/null || true)
case $current in
  v"$NODE_MAJOR".*) log "node $current already installed" ;;
  *)
    base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
    tmp=$(mktemp -d)
    curl -fsSL --retry 3 "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
    file=$(grep -oE "node-v[0-9.]+-linux-${narch}\.tar\.xz" "$tmp/SHASUMS256.txt" | head -n 1)
    [ -n "$file" ] || { log "no linux-${narch} build listed at $base"; exit 1; }
    log "node: downloading $file"
    curl -fsSL --retry 3 "$base/$file" -o "$tmp/$file"
    (cd "$tmp" && grep "  $file\$" SHASUMS256.txt | sha256sum -c --quiet -)
    dir=/opt/${file%.tar.xz}
    rm -rf "$dir"
    tar -xJf "$tmp/$file" -C /opt
    for b in node npm npx corepack; do ln -sfn "$dir/bin/$b" "/usr/local/bin/$b"; done
    rm -rf "$tmp"
    log "node $(node --version) installed in $dir"
    ;;
esac

# ---------------------------------------------------------------- app user and layout
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  log "user: creating $APP_USER"
  useradd --system --create-home --home-dir "$APP_HOME" --shell /sbin/nologin "$APP_USER"
fi
install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$APP_ROOT"

# ---------------------------------------------------------------- PM2
global_root=$(npm root -g)
have_pm2=$(node -p "try { require('$global_root/pm2/package.json').version } catch { '' }")
if [ "$have_pm2" != "$PM2_VERSION" ]; then
  log "pm2: installing $PM2_VERSION (had: ${have_pm2:-none})"
  npm install -g --no-fund --no-audit --loglevel=error "pm2@$PM2_VERSION" >/dev/null
fi
ln -sfn "$(dirname "$(dirname "$global_root")")/bin/pm2" /usr/local/bin/pm2
# systemd unit pm2-idp.service: starts the idp user's PM2 and restores its apps on boot.
pm2 startup systemd -u "$APP_USER" --hp "$APP_HOME" >/dev/null
systemctl enable pm2-"$APP_USER" >/dev/null 2>&1
systemctl start pm2-"$APP_USER"

# ---------------------------------------------------------------- Nginx
# The stock nginx.conf on AL2023 includes default.d/*.conf in its default server.
cat >/etc/nginx/default.d/idp-health.conf <<'EOF'
# Managed by IDP-BootstrapHost. Load balancer / platform health check.
location = /idp-health {
    access_log off;
    default_type text/plain;
    return 200 "ok\n";
}
EOF
cat >/etc/nginx/conf.d/00-idp.conf <<'EOF'
# Managed by IDP-BootstrapHost. Each app adds its own default.d/idp-<app>.conf (D23, D29).
server_tokens off;
EOF
nginx -t -q
systemctl enable nginx >/dev/null 2>&1
if systemctl is-active --quiet nginx; then systemctl reload nginx; else systemctl start nginx; fi

# ---------------------------------------------------------------- check
health=$(curl -fsS http://127.0.0.1/idp-health)
[ "$health" = ok ] || { log "nginx health check failed"; exit 1; }
log "done: node $(node --version), pm2 $PM2_VERSION ($(systemctl is-active pm2-"$APP_USER")), nginx $(nginx -v 2>&1 | sed 's|.*/||') ($(systemctl is-active nginx)), health ok"
