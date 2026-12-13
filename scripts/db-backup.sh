#!/usr/bin/env bash
# Back up or restore the platform's own Postgres (the local Docker one).
#
#   bash scripts/db-backup.sh backup  [-k <keep>]   dump to backups/db/idp-<UTC time>.sql.gz, keep the newest <keep> (default 14)
#   bash scripts/db-backup.sh list                   list the dumps
#   bash scripts/db-backup.sh restore -f <file> -y   load a dump into a NEW database "<db>_restored" (never over the live one)
#
# The dump has no passwords in it; the files are mode 600 in a git-ignored folder.
# Run from the repo root.
# SC2016: the single-quoted commands are meant to expand inside the container, not here.
# shellcheck disable=SC2016,SC2012
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

cmd=${1:-}
[ $# -gt 0 ] && shift
keep=14 file='' yes=''
while [ $# -gt 0 ]; do
  case $1 in
    -k) keep=${2:-}; shift 2 ;;
    -f) file=${2:-}; shift 2 ;;
    -y) yes=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
[[ $keep =~ ^[0-9]{1,3}$ ]] && [ "$keep" -ge 1 ] || die "-k: a number from 1 to 999"

dir=backups/db
compose=(docker compose -f deploy/compose/compose.yaml --env-file .env)
psql_in() { "${compose[@]}" exec -T postgres sh -c "$1"; }

case $cmd in
  backup)
    require_env_file
    mkdir -p "$dir"
    chmod 700 backups "$dir"
    out="$dir/idp-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
    ( umask 077; psql_in 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --clean --if-exists' | gzip -9 > "$out" )
    [ -s "$out" ] || { rm -f "$out"; die "the dump is empty"; }
    gzip -t "$out" || die "the dump is corrupt: $out"
    # Keep the newest <keep> dumps (names sort by time).
    ls -1 "$dir"/idp-*.sql.gz | sort -r | tail -n +"$((keep + 1))" | while read -r old; do rm -f "$old"; done
    echo "$out"
    ;;
  list)
    ls -1 "$dir"/idp-*.sql.gz 2>/dev/null | sort -r || true
    ;;
  restore)
    require_env_file
    [ -f "$file" ] || die "-f: $file is not a file"
    [ -n "$yes" ] || die "restore creates a database \"<db>_restored\"; pass -y to go ahead"
    gzip -t "$file" || die "$file is not a valid gzip file"
    psql_in 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"${POSTGRES_DB}_restored\"" -c "CREATE DATABASE \"${POSTGRES_DB}_restored\""' >/dev/null
    gzip -dc "$file" | "${compose[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "${POSTGRES_DB}_restored" -v ON_ERROR_STOP=1 -q' >/dev/null
    echo "restored into the database \"<db>_restored\" (the live database is untouched)"
    ;;
  *) die "usage: db-backup.sh backup|list|restore (see --help)" ;;
esac
