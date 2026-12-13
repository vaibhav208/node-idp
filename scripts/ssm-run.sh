#!/usr/bin/env bash
# Run an IDP SSM Document on one server, as the operator role (D22): only
# <PREFIX>-* documents, only on instances tagged idp:role=node-host. Waits for
# the result and prints the command's output.
#
# Usage (repo root):
#   bash scripts/ssm-run.sh -s <server> -d <Document> [-p Name=Value]... [-w seconds]
#
#   -s  server name (its idp:server tag), e.g. web-1
#   -d  document without the prefix, e.g. Inspect, BootstrapHost
#   -p  document parameter (repeatable), e.g. -p NodeMajor=24
#   -w  max seconds to wait for the result (default 960)
#   -r  raw: print only the command's own output (for programs reading it)
# Exit code: 0 when the command succeeded on the server, 1 otherwise.
set -euo pipefail
# shellcheck disable=SC2016 # backticks in --query are JMESPath literals, not shell
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

server='' doc='' wait_s=960 raw=''
params='{}'
while [ $# -gt 0 ]; do
  case $1 in
    -s) server=${2:-}; shift 2 ;;
    -d) doc=${2:-}; shift 2 ;;
    -p) kv=${2:-}; shift 2
        [[ $kv == *=* ]] || die "-p needs Name=Value"
        params=$(jq -c --arg k "${kv%%=*}" --arg v "${kv#*=}" '. + {($k): [$v]}' <<<"$params") ;;
    -w) wait_s=${2:-}; shift 2 ;;
    -r) raw=1; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done
if [ -z "$server" ] || [ -z "$doc" ]; then die "need -s <server> and -d <Document> (see --help)"; fi
[[ $server =~ ^[a-z][a-z0-9-]{1,30}[a-z0-9]$ ]] || die "invalid server name: $server"
[[ $doc =~ ^[A-Za-z0-9]+$ ]] || die "invalid document name: $doc (without prefix, e.g. Inspect)"
[[ $wait_s =~ ^[0-9]+$ ]] || die "-w needs seconds"

if [ -n "$raw" ]; then
  # Quiet mode: no progress lines on stdout, only what the document printed.
  step() { :; }
  info() { :; }
  ok() { :; }
fi
require_env_file
tf_applied || die "the root stack isn't applied yet (cd terraform && terraform apply)"
document="$(tf_out document_prefix)-$doc"
operator=$(tf_out operator_role_arn)

# Short-lived operator credentials (1 hour). Kept in a variable, never printed.
creds=$(idp_aws sts assume-role --role-arn "$operator" --role-session-name "idp-ssm-run" \
  --duration-seconds 3600 --query Credentials --output json) || die "could not assume $operator"

(
  idp_aws_env
  unset AWS_PROFILE
  AWS_ACCESS_KEY_ID=$(jq -r .AccessKeyId <<<"$creds")
  AWS_SECRET_ACCESS_KEY=$(jq -r .SecretAccessKey <<<"$creds")
  AWS_SESSION_TOKEN=$(jq -r .SessionToken <<<"$creds")
  export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN

  id=$(aws ec2 describe-instances \
    --filters "Name=tag:idp:server,Values=$server" "Name=tag:idp:role,Values=node-host" "Name=instance-state-name,Values=running" \
    --query 'Reservations[].Instances[].InstanceId' --output text)
  if [ -z "$id" ] || [ "$id" = None ]; then die "no running node host tagged idp:server=$server"; fi
  [[ $id =~ ^i-[0-9a-f]+$ ]] || die "more than one running instance tagged idp:server=$server: $id"

  ping=$(aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$id" \
    --query 'InstanceInformationList[0].PingStatus' --output text)
  [ "$ping" = Online ] || die "$server ($id) is not online in SSM (status: $ping); wait a few minutes after creating it"

  step "$document on $server ($id)"
  cmd_id=$(aws ssm send-command --document-name "$document" --instance-ids "$id" \
    --parameters "$params" --comment "ssm-run $doc on $server" \
    --query 'Command.CommandId' --output text)
  info "command $cmd_id"

  status=Pending
  deadline=$(( $(date +%s) + wait_s ))
  while :; do
    status=$(aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$id" \
      --query Status --output text 2>/dev/null || echo Pending)
    case $status in
      Pending|InProgress|Delayed) ;;
      *) break ;;
    esac
    [ "$(date +%s)" -lt "$deadline" ] || { warn "still $status after ${wait_s}s; check later: aws ssm get-command-invocation --command-id $cmd_id --instance-id $id"; exit 1; }
    sleep 3
  done

  out=$(aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$id" --output json)
  jq -r '.StandardOutputContent' <<<"$out"
  errs=$(jq -r '.StandardErrorContent' <<<"$out")
  [ -n "$errs" ] && [ -z "$raw" ] && printf '%s--- stderr ---%s\n%s\n' "$_c_ylw" "$_c_off" "$errs"
  if [ "$status" = Success ]; then
    ok "$document: Success"
  else
    fail "$document: $status (exit code $(jq -r '.ResponseCode' <<<"$out"))"
    exit 1
  fi
)
