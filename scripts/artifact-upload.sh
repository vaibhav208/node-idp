#!/usr/bin/env bash
# Package a built app folder as a .tgz and upload it to the artifacts bucket
# as s3://<artifacts>/<app>/<env>/<sha>.tgz, where <sha> is the first 12 hex
# characters of the tarball's SHA-256 (D18). Prints only <sha> on stdout.
#
# Manual and test use. In the platform, the app's CI uploads the tested
# artifact with its OIDC deploy role (M0.4c) instead.
#
# Usage (repo root):
#   sha=$(bash scripts/artifact-upload.sh -a <app> -e <env> -d <folder>)
# The folder must contain package.json (and node_modules if the app needs it).
set -euo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

app='' env_name='' dir=''
while [ $# -gt 0 ]; do
  case $1 in
    -a) app=${2:-}; shift 2 ;;
    -e) env_name=${2:-}; shift 2 ;;
    -d) dir=${2:-}; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
[[ $app =~ ^[a-z][a-z0-9-]{1,18}[a-z0-9]$ ]] || die "-a: app name, 3-20 of a-z 0-9 -"
[[ $env_name =~ ^[a-z][a-z0-9-]{1,14}$ ]] || die "-e: environment name, e.g. dev"
[ -f "$dir/package.json" ] || die "-d: $dir has no package.json"

require_env_file
tf_applied || die "the root stack isn't applied yet"
bucket=$(tf_out artifacts_bucket)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Plain tar: no macOS metadata (._ files, xattrs), owner and mode normalised.
tar_flags=(--exclude .git --exclude .env --exclude '.env.*')
if grep -q bsdtar <<<"$(tar --version 2>/dev/null)"; then
  tar_flags+=(--no-mac-metadata --no-xattrs --uname root --gname root)
  COPYFILE_DISABLE=1 tar -czf "$tmp/a.tgz" "${tar_flags[@]}" -C "$dir" .
else
  tar_flags+=(--owner 0 --group 0 --numeric-owner --sort=name)
  tar -czf "$tmp/a.tgz" "${tar_flags[@]}" -C "$dir" .
fi

if have sha256sum; then sum=$(sha256sum "$tmp/a.tgz"); else sum=$(shasum -a 256 "$tmp/a.tgz"); fi
sha=${sum:0:12}
key="$app/$env_name/$sha.tgz"

idp_aws s3 cp --only-show-errors "$tmp/a.tgz" "s3://$bucket/$key" >&2
printf 'uploaded s3://%s/%s (%s bytes)\n' "$bucket" "$key" "$(wc -c <"$tmp/a.tgz" | tr -d ' ')" >&2
printf '%s\n' "$sha"
