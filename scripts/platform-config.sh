#!/usr/bin/env bash
# Put the platform host's configuration into Parameter Store (SecureString), where the
# host reads it when IDP-PlatformSetup runs (D36). Secrets go straight from your .env to
# AWS; they are never printed and never enter Terraform state.
#
#   bash scripts/platform-config.sh push     upload (or refresh) the configuration
#   bash scripts/platform-config.sh delete   remove it
#   bash scripts/platform-config.sh status   say what exists (names only)
#
# The host's .env is yours minus the AWS keys (the host uses its instance role), with
# these set for it: AWS_AUTH_METHOD=role, API_HOST/POSTGRES_HOST=127.0.0.1, LOG_DIR=.logs,
# OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4317, and the GitHub App key at secrets/github-app.pem.
# With IDP_PUBLIC_URL_HOST=<url> in the environment (idp-up sets it when the ALB door is open) the host
# uses that URL and trusts the ALB's X-Forwarded-For.
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

cmd=${1:-}
case $cmd in push|delete|status) ;; -h|--help|'') sed -n '2,12p' "$0"; exit 0 ;; *) die "unknown command: $cmd" ;; esac

require_env_file
prefix=$(env_get IDP_NAME_PREFIX); prefix=${prefix:-idp}
base="/$prefix/platform"

case $cmd in
  status)
    idp_aws ssm get-parameters-by-path --path "$base/" --query 'Parameters[].[Name,Type,LastModifiedDate]' --output text | sort
    ;;
  delete)
    for n in env github-app; do idp_aws ssm delete-parameter --name "$base/$n" >/dev/null 2>&1 || true; done
    ok "removed $base/env and $base/github-app"
    ;;
  push)
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    chmod 700 "$tmp"
    overrides='AWS_AUTH_METHOD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_PROFILE API_HOST POSTGRES_HOST IDP_PUBLIC_URL GRAFANA_ROOT_URL TRUST_PROXY LOG_DIR OTEL_EXPORTER_OTLP_ENDPOINT GITHUB_APP_PRIVATE_KEY_FILE'
    # Keep every setting except the ones the host sets itself; drop comments and blanks (size).
    ( umask 077
      awk -v drop="$overrides" '
        BEGIN { n = split(drop, d, " "); for (i = 1; i <= n; i++) skip[d[i]] = 1 }
        /^[[:space:]]*(#|$)/ { next }
        { line = $0; sub(/\r$/, "", line); k = line; sub(/^[[:space:]]*(export[[:space:]]+)?/, "", k); sub(/[[:space:]]*=.*/, "", k)
          if (!(k in skip)) print line }' "$IDP_ENV_FILE" >"$tmp/env"
      {
        echo "AWS_AUTH_METHOD=role"
        echo "API_HOST=127.0.0.1"
        echo "POSTGRES_HOST=127.0.0.1"
        echo "LOG_DIR=.logs"
        echo "OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4317"
        echo "GITHUB_APP_PRIVATE_KEY_FILE=secrets/github-app.pem"
        # Through the ALB the address people open is the ALB's; otherwise it is the tunnel's (your local port).
        if [ -n "${IDP_PUBLIC_URL_HOST:-}" ]; then
          echo "IDP_PUBLIC_URL=$IDP_PUBLIC_URL_HOST"
          echo "GRAFANA_ROOT_URL=${IDP_PUBLIC_URL_HOST%/}/grafana/"
          echo "TRUST_PROXY=true"
        else
          echo "IDP_PUBLIC_URL=$(env_get IDP_PUBLIC_URL)"
        fi
      } >>"$tmp/env" )
    # Parameter Store's intelligent tier takes values up to 8 KB.
    [ "$(wc -c <"$tmp/env")" -lt 8000 ] || die "the configuration is larger than 8 KB; trim .env"
    idp_aws ssm put-parameter --name "$base/env" --type SecureString --tier Intelligent-Tiering \
      --overwrite --value "file://$tmp/env" >/dev/null
    ok "uploaded $base/env ($(grep -c . "$tmp/env") settings, no AWS keys)"

    key=$(env_get GITHUB_APP_PRIVATE_KEY_FILE)
    key=${key:-.secrets/github-app.pem}
    [[ $key = /* ]] || key="$IDP_ROOT/$key"
    if [ -s "$key" ]; then
      idp_aws ssm put-parameter --name "$base/github-app" --type SecureString --tier Intelligent-Tiering \
        --overwrite --value "file://$key" >/dev/null
      ok "uploaded $base/github-app (the GitHub App key)"
    else
      warn "no GitHub App key at $key: creating apps from ZIPs will not work on the host"
    fi
    ;;
esac
