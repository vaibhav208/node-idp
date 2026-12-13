#!/usr/bin/env bash
# Upload a folder of backup files to the backups bucket as
# s3://<backups>/<app>/<timestamp>/..., which S3 deletes after BACKUP_RETENTION_DAYS
# (default 10). Used by the API before it deletes an app. Prints one line:
#   s3://<bucket>/<app>/<timestamp>/
#
# Usage (repo root):
#   bash scripts/backup-put.sh -a <app> -d <folder>
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

app='' dir=''
while [ $# -gt 0 ]; do
  case $1 in
    -a) app=${2:-}; shift 2 ;;
    -d) dir=${2:-}; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
[[ $app =~ ^[a-z][a-z0-9-]{1,38}[a-z0-9]$ ]] || die "-a: app name, 3-40 of a-z 0-9 -"
[ -d "$dir" ] || die "-d: $dir is not a folder"
[ -n "$(ls -A "$dir")" ] || die "-d: $dir is empty"

require_env_file
tf_applied || die "the root stack isn't applied yet"
bucket=$(tf_out backups_bucket)
[ -n "$bucket" ] || die "the root stack has no backups bucket yet: run terraform apply"

stamp=$(date -u +%Y%m%dT%H%M%SZ)
dest="s3://$bucket/$app/$stamp/"
idp_aws s3 cp --recursive --only-show-errors "$dir" "$dest" >&2
printf '%s\n' "$dest"
