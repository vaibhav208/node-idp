#!/bin/sh
# shellcheck shell=sh
# IDP-DeployRelease: deploy one built artifact of an app to this server (D18,
# D23, D29). Runs as root through SSM. Terraform replaces __ARTIFACTS_BUCKET__
# with the artifacts bucket name when it builds the document.
#
# Parameters (validated by SSM with allowedPattern, and again below):
#   AppName   app name and URL path segment      ^[a-z][a-z0-9-]{1,18}[a-z0-9]$
#   Env       environment, e.g. dev              ^[a-z][a-z0-9-]{1,14}$
#   Sha       artifact id (content hash)         ^[0-9a-f]{7,64}$
#   Port      the app's port on this server      1024..65535
#   MemoryMb  PM2 restarts the app above this    16..65535
#
# Steps: s3://<bucket>/<app>/<env>/<sha>.tgz -> releases/<sha> -> link shared/
# -> pre-flight (start it on a temporary port; a failing release never goes
# live) -> switch current -> PM2 startOrReload (user idp) -> Nginx location /<app>/
# -> health check. If the app doesn't answer, current goes back to the
# previous release and the command fails. Keeps the 5 newest releases.
set -eu

APP='{{ AppName }}'
ENV='{{ Env }}'
SHA='{{ Sha }}'
PORT='{{ Port }}'
MEM='{{ MemoryMb }}'
BUCKET='__ARTIFACTS_BUCKET__'
PARAM_PREFIX='__PARAM_PREFIX__'

APP_USER=idp
KEEP=5
export HOME=/root
export PATH=/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin

log() { printf '[deploy %s] %s\n' "$APP" "$*"; }
die() { log "ERROR: $*"; exit 1; }
matches() { printf '%s' "$1" | grep -Eq "$2"; }
as_app() { runuser -u "$APP_USER" -- env HOME=/home/$APP_USER PM2_HOME=/home/$APP_USER/.pm2 "$@"; }

# ---------------------------------------------------------------- validate (again)
matches "$APP" '^[a-z][a-z0-9-]{1,18}[a-z0-9]$' || die "bad AppName"
matches "$ENV" '^[a-z][a-z0-9-]{1,14}$' || die "bad Env"
matches "$SHA" '^[0-9a-f]{7,64}$' || die "bad Sha"
if ! matches "$PORT" '^[1-9][0-9]{3,4}$' || [ "$PORT" -lt 1024 ] || [ "$PORT" -gt 65535 ]; then die "Port must be 1024..65535"; fi
if ! matches "$MEM" '^[1-9][0-9]{1,4}$' || [ "$MEM" -lt 16 ] || [ "$MEM" -gt 65535 ]; then die "MemoryMb must be 16..65535"; fi
id -u "$APP_USER" >/dev/null 2>&1 || die "server not bootstrapped (run IDP-BootstrapHost first)"

BASE=/var/www/idp/$APP
REL=$BASE/releases/$SHA
NGINX_FILE=/etc/nginx/default.d/idp-$APP.conf

# Another app on this server must not own the port (D29).
for f in /etc/nginx/default.d/idp-*.conf; do
  if [ ! -f "$f" ] || [ "$f" = "$NGINX_FILE" ]; then continue; fi
  if grep -q "127\.0\.0\.1:$PORT/" "$f"; then die "port $PORT is already used by $(basename "$f" .conf)"; fi
done

# ---------------------------------------------------------------- release
install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$BASE" "$BASE/releases" "$BASE/shared" "$BASE/shared/logs"
if [ -d "$REL" ]; then
  log "release $SHA already on disk"
else
  log "downloading s3://$BUCKET/$APP/$ENV/$SHA.tgz"
  tmp=$(mktemp -d "$BASE/releases/.incoming.XXXXXX")
  aws s3 cp --only-show-errors "s3://$BUCKET/$APP/$ENV/$SHA.tgz" "$tmp/artifact.tgz" || { rm -rf "$tmp"; die "download failed"; }
  mkdir "$tmp/x"
  tar -xzf "$tmp/artifact.tgz" -C "$tmp/x" --no-same-owner || { rm -rf "$tmp"; die "artifact is not a valid .tgz"; }
  [ -f "$tmp/x/package.json" ] || { rm -rf "$tmp"; die "artifact has no package.json at its root"; }
  chown -R "$APP_USER:$APP_USER" "$tmp/x"
  mv "$tmp/x" "$REL"
  rm -rf "$tmp"
fi

# shared/: the app's .env (kept across releases, mode 600) and logs.
[ -f "$BASE/shared/.env" ] || install -o "$APP_USER" -g "$APP_USER" -m 0600 /dev/null "$BASE/shared/.env"
ln -sfn ../../shared/.env "$REL/.env"

# Runtime settings set in the IDP (Parameter Store: $PARAM_PREFIX/<app>/<env>/<NAME>, secrets
# encrypted) become the app's .env. If none are set, an .env you made by hand is left alone;
# a file written by an earlier deploy is emptied when the last setting was removed.
MANAGED_MARK='# managed by the IDP: change these in the IDP, not here'
params=$(aws ssm get-parameters-by-path --path "$PARAM_PREFIX/$APP/$ENV/" --with-decryption \
  --query 'Parameters[].[Name,Value]' --output json 2>/dev/null) || die "could not read the app's settings from Parameter Store"
count=$(printf '%s' "$params" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).length))')
if [ "$count" -gt 0 ]; then
  printf '%s' "$params" | node -e '
    let d = "";
    process.stdin.on("data", (c) => (d += c)).on("end", () => {
      const out = [process.argv[1]];
      for (const [name, value] of JSON.parse(d)) {
        const key = name.split("/").pop();
        if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(key)) continue;
        // The Node env-file parser unescapes nothing inside quotes, so pick a quote character
        // the value does not contain (single quotes first: they expand nothing either).
        const q = ["\x27", "`", "\""].find((c) => !value.includes(c));
        if (q === undefined) {
          console.error("the value of " + key + " contains every kind of quote and cannot be stored");
          process.exit(3);
        }
        out.push(key + "=" + q + value.replace(/\r\n/g, "\n") + q);
      }
      process.stdout.write(out.join("\n") + "\n");
    });' "$MANAGED_MARK" >"$BASE/shared/.env.new" || { rm -f "$BASE/shared/.env.new"; die "could not write the app's settings (see above)"; }
  chown "$APP_USER:$APP_USER" "$BASE/shared/.env.new"
  chmod 0600 "$BASE/shared/.env.new"
  mv -f "$BASE/shared/.env.new" "$BASE/shared/.env"
  log "runtime settings: $count loaded into .env"
elif [ "$(head -n 1 "$BASE/shared/.env")" = "$MANAGED_MARK" ]; then
  : >"$BASE/shared/.env"
  log "runtime settings: none left, .env emptied"
fi

MAIN=$(node -p "require('$REL/package.json').main || 'index.js'")
[ -f "$REL/$MAIN" ] || die "entry point $MAIN (package.json main) not found in the artifact"

# ---------------------------------------------------------------- PM2 config (release independent)
cat >"$BASE/shared/ecosystem.config.cjs" <<EOF
// Managed by IDP-DeployRelease. One PM2 app; cwd follows the current symlink.
module.exports = {
  apps: [{
    name: '$APP',
    cwd: '$BASE/current',
    script: '$MAIN',
    node_args: ['--env-file-if-exists=.env'],
    exec_mode: 'fork',
    max_memory_restart: '${MEM}M',
    out_file: '$BASE/shared/logs/out.log',
    error_file: '$BASE/shared/logs/error.log',
    merge_logs: true,
    time: true,
    env: { NODE_ENV: 'production', PORT: '$PORT', APP_BASE_PATH: '/$APP', IDP_ENV: '$ENV' },
  }],
};
EOF
chown "$APP_USER:$APP_USER" "$BASE/shared/ecosystem.config.cjs"

# ---------------------------------------------------------------- switch
prev=$(basename "$(readlink "$BASE/current" 2>/dev/null || echo none)")
switch_to() {
  ln -sfn "releases/$1" "$BASE/current.new"
  mv -fT "$BASE/current.new" "$BASE/current"
  as_app pm2 startOrReload "$BASE/shared/ecosystem.config.cjs" --update-env >/dev/null
  as_app pm2 save >/dev/null
}
healthy() {
  i=0
  while [ $i -lt 30 ]; do
    code=$(curl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:$PORT/" || true)
    case $code in 000|5*) ;; *) return 0 ;; esac
    i=$((i + 1)); sleep 1
  done
  return 1
}

# ---------------------------------------------------------------- pre-flight
# Start the new release on a free temporary port, beside the live one, and
# check that it answers. A release that crashes or hangs never goes live.
preflight() {
  pf_port=49152
  while [ -n "$(ss -ltnH "sport = :$pf_port" 2>/dev/null)" ]; do pf_port=$((pf_port + 1)); done
  pidfile=$(mktemp)
  chown "$APP_USER" "$pidfile"
  runuser -u "$APP_USER" -- env -i PATH="$PATH" HOME=/home/$APP_USER NODE_ENV=production PORT="$pf_port" \
    APP_BASE_PATH="/$APP" IDP_ENV="$ENV" \
    sh -c 'cd "$1" && echo $$ >"$2" && exec node --env-file-if-exists=.env "$3"' preflight "$REL" "$pidfile" "$MAIN" \
    >"$BASE/shared/logs/preflight.log" 2>&1 &
  result=1 i=0
  while [ $i -lt 20 ]; do
    sleep 1; i=$((i + 1))
    pid=$(cat "$pidfile" 2>/dev/null || true)
    [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null && break   # exited: crashed on start
    code=$(curl -s -o /dev/null -m 2 -w '%{http_code}' "http://127.0.0.1:$pf_port/" || true)
    case $code in 000|5*) ;; *) result=0; break ;; esac
  done
  pid=$(cat "$pidfile" 2>/dev/null || true)
  [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -f "$pidfile"
  return $result
}

if preflight; then
  log "pre-flight: release $SHA answered on a temporary port"
else
  log "pre-flight: release $SHA did not answer within 20 s; the live release was not touched"
  tail -n 20 "$BASE/shared/logs/preflight.log" 2>/dev/null || true
  die "release $SHA failed pre-flight (current stays $prev)"
fi

log "switching current: $prev -> $SHA"
switch_to "$SHA"
touch "$REL"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $SHA" >>"$BASE/shared/releases.log"

if ! healthy; then
  if [ "$prev" != none ] && [ "$prev" != "$SHA" ] && [ -d "$BASE/releases/$prev" ]; then
    log "app did not answer on port $PORT; rolling back to $prev"
    switch_to "$prev"
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $prev rollback-after-failed-$SHA" >>"$BASE/shared/releases.log"
  fi
  as_app pm2 logs "$APP" --lines 20 --nostream 2>&1 | tail -n 25 || true
  die "release $SHA is not healthy"
fi

# ---------------------------------------------------------------- Nginx (path /<app>/, D23)
new_conf=$(mktemp)
cat >"$new_conf" <<EOF
# Managed by IDP-DeployRelease for app $APP (port $PORT). Do not edit.
location = /$APP { return 301 /$APP/; }
location /$APP/ {
    proxy_pass http://127.0.0.1:$PORT/;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-Prefix /$APP;
    proxy_set_header Connection "";
}
EOF
if ! cmp -s "$new_conf" "$NGINX_FILE"; then
  backup=''
  if [ -f "$NGINX_FILE" ]; then backup=$(mktemp); cp -p "$NGINX_FILE" "$backup"; fi
  install -m 0644 "$new_conf" "$NGINX_FILE"
  if nginx -t -q 2>/dev/null; then
    systemctl reload nginx
    log "nginx: /$APP/ -> 127.0.0.1:$PORT"
  else
    if [ -n "$backup" ]; then cp -p "$backup" "$NGINX_FILE"; else rm -f "$NGINX_FILE"; fi
    rm -f "$new_conf" "$backup"
    die "nginx rejected the new config; the previous one is restored"
  fi
  rm -f "$backup"
fi
rm -f "$new_conf"

code=$(curl -s -o /dev/null -m 3 -w '%{http_code}' "http://127.0.0.1/$APP/" || true)
case $code in 000|5*) die "app is up on $PORT but Nginx /$APP/ answers $code" ;; esac

# ---------------------------------------------------------------- keep the newest releases
find "$BASE/releases" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%T@ %f\n' | sort -rn |
  tail -n +$((KEEP + 1)) | cut -d' ' -f2 | while read -r old; do
    [ "$old" = "$SHA" ] || [ "$old" = "$prev" ] || { rm -rf "${BASE:?}/releases/$old"; log "removed old release $old"; }
  done

log "done: $SHA live at /$APP/ (port $PORT, memory limit ${MEM} MB, previous: $prev)"
