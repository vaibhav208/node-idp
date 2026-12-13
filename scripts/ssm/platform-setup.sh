#!/bin/sh
# shellcheck shell=sh
# IDP-PlatformSetup: install or update the IDP itself on the platform host (D36).
# Runs as root via SSM. Safe to re-run: it brings the host to the state of the
# requested code version (PlatformRef) and the current configuration.
#
# Parameters (validated by SSM with allowedPattern, and again below):
#   PlatformRef   git tag or branch of the platform repo
#   PlatformRepo  owner/name of the platform repo (public)
#   ConfigParam   Parameter Store prefix, e.g. /idp/platform. It holds:
#                   <prefix>/env          the platform's .env (SecureString)
#                   <prefix>/github-app   the GitHub App private key (SecureString)
#                   <prefix>/root-outputs non-secret facts about the shared stack
#
# What it sets up: Docker + Compose (Postgres and the monitoring stack), Terraform,
# Node.js and pnpm, the code in /opt/idp, the database schema, the API and worker
# as systemd services, the web UI behind Nginx on 127.0.0.1:8080 (reached only
# through an SSM port-forward), and Grafana/Loki/Alloy/Telegraf/InfluxDB.
set -eu

REF='{{ PlatformRef }}'
REPO='{{ PlatformRepo }}'
CFG='{{ ConfigParam }}'

NODE_MAJOR=24
TF_VERSION=1.17.2
COMPOSE_VERSION=v5.0.2
APP_USER=idpplatform
DIR=/opt/idp

export HOME=/root
export PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin
export AWS_PAGER=""

log() { printf '[platform] %s\n' "$*"; }
die() { log "ERROR: $*"; exit 1; }
matches() { printf '%s' "$1" | grep -Eq "$2"; }
# quiet LABEL CMD...: run a noisy command with its output in a file; show only the tail if it fails.
quiet() {
  label=$1; shift
  if ! "$@" >"$tmp/quiet.log" 2>&1; then
    log "ERROR: $label failed; last lines:"
    tail -n 25 "$tmp/quiet.log" | cut -c1-200
    exit 1
  fi
}
as_app() { runuser -u "$APP_USER" -- env HOME=/home/$APP_USER PATH="$PATH" "$@"; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

matches "$REF" '^[A-Za-z0-9._/-]{1,60}$' || die "bad PlatformRef"
matches "$REPO" '^[A-Za-z0-9._-]{1,40}/[A-Za-z0-9._-]{1,100}$' || die "bad PlatformRepo"
matches "$CFG" '^/[a-z0-9-]{1,30}/platform$' || die "bad ConfigParam"

case $(uname -m) in
  x86_64) NARCH=x64; TARCH=amd64; CARCH=x86_64 ;;
  aarch64) NARCH=arm64; TARCH=arm64; CARCH=aarch64 ;;
  *) die "unsupported CPU: $(uname -m)" ;;
esac
REGION=$(curl -fsS -m 3 -H "X-aws-ec2-metadata-token: $(curl -fsS -m 3 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' http://169.254.169.254/latest/api/token)" http://169.254.169.254/latest/meta-data/placement/region)
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"


# ---------------------------------------------------------------- packages
log "packages"
dnf install -y -q docker git nginx jq tar gzip xz unzip >/dev/null
systemctl enable --now docker >/dev/null 2>&1

# Docker Compose plugin (checksum verified).
if ! docker compose version 2>/dev/null | grep -q "${COMPOSE_VERSION#v}"; then
  log "docker compose $COMPOSE_VERSION"
  base="https://github.com/docker/compose/releases/download/$COMPOSE_VERSION"
  curl -fsSL --retry 3 "$base/docker-compose-linux-$CARCH" -o "$tmp/docker-compose"
  curl -fsSL --retry 3 "$base/docker-compose-linux-$CARCH.sha256" -o "$tmp/docker-compose.sha256"
  (cd "$tmp" && printf '%s  docker-compose\n' "$(cut -d' ' -f1 docker-compose.sha256)" | sha256sum -c --quiet -)
  install -d /usr/local/lib/docker/cli-plugins
  install -m 0755 "$tmp/docker-compose" /usr/local/lib/docker/cli-plugins/docker-compose
fi

# Terraform (checksum verified against HashiCorp's SHA256SUMS).
if ! terraform version 2>/dev/null | head -n 1 | grep -q "v$TF_VERSION"; then
  log "terraform $TF_VERSION"
  base="https://releases.hashicorp.com/terraform/$TF_VERSION"
  file="terraform_${TF_VERSION}_linux_${TARCH}.zip"
  curl -fsSL --retry 3 "$base/$file" -o "$tmp/$file"
  curl -fsSL --retry 3 "$base/terraform_${TF_VERSION}_SHA256SUMS" -o "$tmp/SHA256SUMS"
  (cd "$tmp" && grep "  $file\$" SHA256SUMS | sha256sum -c --quiet -)
  unzip -qo "$tmp/$file" terraform -d "$tmp"
  install -m 0755 "$tmp/terraform" /usr/local/bin/terraform
fi

# Node.js (checksum verified) and pnpm.
if ! node --version 2>/dev/null | grep -q "^v$NODE_MAJOR\."; then
  log "node $NODE_MAJOR"
  base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  curl -fsSL --retry 3 "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  file=$(grep -oE "node-v[0-9.]+-linux-${NARCH}\.tar\.xz" "$tmp/SHASUMS256.txt" | head -n 1)
  [ -n "$file" ] || die "no Node $NODE_MAJOR build for $NARCH"
  curl -fsSL --retry 3 "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep "  $file\$" SHASUMS256.txt | sha256sum -c --quiet -)
  dest="/opt/${file%.tar.xz}"
  [ -d "$dest" ] || tar -xJf "$tmp/$file" -C /opt
  for b in node npm npx; do ln -sf "$dest/bin/$b" "/usr/local/bin/$b"; done
fi
PNPM_VERSION=12.22.0
if ! pnpm --version 2>/dev/null | grep -q "^$PNPM_VERSION\$"; then
  log "pnpm $PNPM_VERSION"
  npm install -g --silent "pnpm@$PNPM_VERSION" >/dev/null 2>&1
  ln -sf "$(npm prefix -g)/bin/pnpm" /usr/local/bin/pnpm
fi

# ---------------------------------------------------------------- user and code
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "/home/$APP_USER" --shell /sbin/nologin "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$DIR"

log "code: $REPO @ $REF"
if [ ! -d "$DIR/.git" ]; then
  as_app git clone --quiet "https://github.com/$REPO.git" "$DIR"
fi
as_app git -C "$DIR" fetch --quiet --depth 1 origin "$REF"
as_app git -C "$DIR" checkout --quiet -f FETCH_HEAD
log "at $(as_app git -C "$DIR" rev-parse --short HEAD)"

# ---------------------------------------------------------------- configuration (secrets stay out of Terraform state)
log "configuration from Parameter Store ($CFG)"
getp() { aws ssm get-parameter --name "$1" --with-decryption --query Parameter.Value --output text; }
( umask 077; getp "$CFG/env" > "$tmp/env" )
[ -s "$tmp/env" ] || die "$CFG/env is empty: run scripts/platform-config.sh push"
install -o "$APP_USER" -g "$APP_USER" -m 0600 "$tmp/env" "$DIR/.env"
install -d -o "$APP_USER" -g "$APP_USER" -m 0700 "$DIR/secrets"
if getp "$CFG/github-app" > "$tmp/pem" 2>/dev/null && [ -s "$tmp/pem" ]; then
  install -o "$APP_USER" -g "$APP_USER" -m 0600 "$tmp/pem" "$DIR/secrets/github-app.pem"
fi
getp "$CFG/root-outputs" > "$tmp/outputs.json" 2>/dev/null || die "$CFG/root-outputs is missing (is the platform host enabled in the root stack?)"
jq -e 'type == "object"' "$tmp/outputs.json" >/dev/null || die "root-outputs is not valid JSON"
install -o "$APP_USER" -g "$APP_USER" -m 0644 "$tmp/outputs.json" "$DIR/terraform/.outputs.json"

# ---------------------------------------------------------------- dependencies, database, monitoring
log "dependencies"
quiet "pnpm install" as_app sh -c "cd $DIR && pnpm install --frozen-lockfile --reporter=silent"
quiet "prisma generate" as_app sh -c "cd $DIR && pnpm generate"

log "database"
quiet "postgres" sh -c "cd $DIR && docker compose -f deploy/compose/compose.yaml --env-file .env up -d --wait --quiet-pull postgres"
quiet "database migrations" as_app sh -c "cd $DIR && pnpm db:migrate"

log "monitoring (Grafana, Loki, Alloy, Telegraf, InfluxDB)"
quiet "observability secrets" as_app bash "$DIR/scripts/init-observability.sh"
install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$DIR/.logs"
quiet "monitoring stack" sh -c "cd $DIR && docker compose -f deploy/compose/compose.yaml --env-file .env --profile observability up -d --wait --quiet-pull"

log "web build"
quiet "web build" as_app sh -c "cd $DIR && pnpm --filter @idp/web build"

# ---------------------------------------------------------------- services
log "services"
for svc in api worker; do
  cat >"/etc/systemd/system/idp-$svc.service" <<UNIT
[Unit]
Description=IDP $svc
After=network-online.target docker.service
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$DIR/apps/$svc
Environment=HOME=/home/$APP_USER
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/local/bin/node src/main.ts
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
done
systemctl daemon-reload

# Nginx: the UI and /api on port 8080. The host has no public address; its security group
# admits only the ALB (and only when PLATFORM_INGRESS_CIDRS is set).
cat >/etc/nginx/conf.d/idp-platform.conf <<NGINX
map \$http_upgrade \$connection_upgrade { default upgrade; '' close; }
server {
  listen 8080;  # reachable only through the ALB (security group) or the SSM tunnel
  server_name _;
  root $DIR/apps/web/dist;
  client_max_body_size 110m;
  location /api/ {
    proxy_pass http://127.0.0.1:3000/;
    proxy_set_header Host \$host;
    proxy_set_header X-Request-Id \$request_id;
    proxy_read_timeout 120s;
  }
  location /grafana/ {
    proxy_pass http://127.0.0.1:3001;
    proxy_set_header Host \$host;
    proxy_set_header Upgrade \$http_upgrade;
    proxy_set_header Connection \$connection_upgrade;
  }
  location / {
    try_files \$uri /index.html;
  }
}
NGINX
nginx -t -q || die "nginx config is invalid"

systemctl enable idp-api idp-worker nginx >/dev/null 2>&1
systemctl restart idp-api idp-worker
systemctl restart nginx

# ---------------------------------------------------------------- health
log "waiting for the API"
i=0
until curl -fsS -m 3 http://127.0.0.1:8080/api/readyz >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -lt 40 ] || { journalctl -u idp-api -n 20 --no-pager | tail -20; die "the API did not become ready"; }
  sleep 3
done
curl -fsS -m 3 http://127.0.0.1:8080/ | grep -qi "<div id=\"root\"" || die "the web UI is not served"
log "ready: API, worker, UI and monitoring are up on this host (version $(as_app git -C "$DIR" rev-parse --short HEAD))"
