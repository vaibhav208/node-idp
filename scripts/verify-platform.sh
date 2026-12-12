#!/usr/bin/env bash
# Check the shared AWS infrastructure created by terraform/ (M0.3).
# Read-only: it only describes resources and simulates IAM policies.
# Never prints secret values.
#
# Usage (repo root):  bash scripts/verify-platform.sh
# Exit code: 0 = all good (warnings allowed), 1 = something is wrong or missing.
# shellcheck disable=SC2016 # backticks in --query are JMESPath literals, not shell
set -uo pipefail
# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

case ${1:-} in
  -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
  '') ;;
  *) die "unknown option: $1 (see --help)" ;;
esac

require_env_file
have jq || die "jq not found (bash scripts/setup-mac.sh)"
have terraform || die "terraform not found (bash scripts/setup-mac.sh)"
tf_applied || die "no root state in terraform/. Apply first: cd terraform && terraform apply"

account=$(tf_out account_id)
region=$(tf_out region)
prefix=$(tf_out name_prefix)

# ---------------------------------------------------------------- identity
step "AWS identity"
caller=$(idp_aws sts get-caller-identity --output json 2>/dev/null) || die "AWS credentials from .env don't work (bash scripts/verify-prereqs.sh)"
if [ "$(jq -r .Account <<<"$caller")" = "$account" ]; then
  ok "account $account, region $region, prefix $prefix"
else
  die "credentials belong to another account than the one in terraform state"
fi

# ---------------------------------------------------------------- S3
check_bucket() {
  local label=$1 bucket=$2 v pab enc pol
  if ! idp_aws s3api head-bucket --bucket "$bucket" >/dev/null 2>&1; then
    fail "$label bucket $bucket: not found"; return
  fi
  v=$(idp_aws s3api get-bucket-versioning --bucket "$bucket" --query Status --output text 2>/dev/null)
  pab=$(idp_aws s3api get-public-access-block --bucket "$bucket" --output json 2>/dev/null |
    jq '[.PublicAccessBlockConfiguration[]] | all' 2>/dev/null)
  enc=$(idp_aws s3api get-bucket-encryption --bucket "$bucket" \
    --query 'ServerSideEncryptionConfiguration.Rules[0].ApplyServerSideEncryptionByDefault.SSEAlgorithm' --output text 2>/dev/null)
  pol=$(idp_aws s3api get-bucket-policy --bucket "$bucket" --query Policy --output text 2>/dev/null |
    jq -r '[.Statement[].Sid] | index("DenyInsecureTransport") != null' 2>/dev/null)
  if [ "$v" = Enabled ] && [ "$pab" = true ] && [ -n "$enc" ] && [ "$enc" != None ] && [ "$pol" = true ]; then
    ok "$label bucket $bucket: versioned, private, encrypted ($enc), TLS only"
  else
    fail "$label bucket $bucket: versioning=${v:-?} public-access-blocked=${pab:-?} encryption=${enc:-?} tls-only=${pol:-?}"
  fi
}

step "S3 buckets"
check_bucket state "$(tf_out state_bucket)"
check_bucket artifacts "$(tf_out artifacts_bucket)"

# ---------------------------------------------------------------- network
step "Network"
vpc=$(tf_out vpc_id)
state=$(idp_aws ec2 describe-vpcs --vpc-ids "$vpc" --query 'Vpcs[0].State' --output text 2>/dev/null)
if [ "$state" = available ]; then ok "VPC $vpc available"; else fail "VPC $vpc: ${state:-not found}"; fi

read -r -a subnets <<<"$(tf_out public_subnet_ids) $(tf_out private_subnet_ids)"
want=${#subnets[@]}
have_n=$(idp_aws ec2 describe-subnets --subnet-ids "${subnets[@]}" \
  --query 'length(Subnets[?State==`available`])' --output text 2>/dev/null)
if [ "${have_n:-0}" = "$want" ]; then ok "$want subnets available in $(tf_out availability_zones)"; else fail "subnets: ${have_n:-0} of $want available"; fi

ep=$(idp_aws ec2 describe-vpc-endpoints --filters "Name=vpc-id,Values=$vpc" "Name=service-name,Values=com.amazonaws.$region.s3" \
  --query 'VpcEndpoints[0].State' --output text 2>/dev/null)
if [ "$ep" = available ]; then ok "S3 gateway endpoint available"; else fail "S3 gateway endpoint: ${ep:-missing}"; fi

rtb=$(tf_out private_route_table_id)
route=$(idp_aws ec2 describe-route-tables --route-table-ids "$rtb" \
  --query 'RouteTables[0].Routes[?DestinationCidrBlock==`0.0.0.0/0`].State | [0]' --output text 2>/dev/null)
case $(tf_out nat_mode) in
  instance)
    nat=$(tf_out nat_instance_id)
    read -r nstate sdc <<<"$(idp_aws ec2 describe-instances --instance-ids "$nat" \
      --query 'Reservations[0].Instances[0].[State.Name,SourceDestCheck]' --output text 2>/dev/null)"
    if [ "$nstate" = running ] && [ "$sdc" = False ]; then ok "NAT instance $nat running, source/dest check off"
    else fail "NAT instance $nat: state=${nstate:-?} source-dest-check=${sdc:-?}"; fi
    ping=$(idp_aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$nat" \
      --query 'InstanceInformationList[0].PingStatus' --output text 2>/dev/null)
    if [ "$ping" = Online ]; then ok "NAT instance online in SSM"; else warn "NAT instance not (yet) online in SSM: ${ping:-not registered}; give it a few minutes after apply"; fi
    ;;
  gateway)
    ng=$(idp_aws ec2 describe-nat-gateways --nat-gateway-ids "$(tf_out nat_gateway_id)" --query 'NatGateways[0].State' --output text 2>/dev/null)
    if [ "$ng" = available ]; then ok "NAT gateway available"; else fail "NAT gateway: ${ng:-missing}"; fi
    ;;
  none) warn "NAT_MODE=none: private subnets have no internet egress (servers can't install packages)" ;;
esac
if [ "$(tf_out nat_mode)" != none ]; then
  if [ "$route" = active ]; then ok "private default route active"; else fail "private default route: ${route:-missing}"; fi
fi

# ---------------------------------------------------------------- ALB (D23)
alb_dns=$(tf_out alb_dns_name)
if [ -n "$alb_dns" ]; then
  step "Shared ALB"
  read -r lb_state lb_scheme <<<"$(idp_aws elbv2 describe-load-balancers --names "$(tf_out name_prefix)-alb" \
    --query 'LoadBalancers[0].[State.Code,Scheme]' --output text 2>/dev/null)"
  if [ "$lb_state" = active ] && [ "$lb_scheme" = internet-facing ]; then ok "ALB active: http://$alb_dns/"; else fail "ALB: state=${lb_state:-missing} scheme=${lb_scheme:-?}"; fi
  code=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://$alb_dns/idp-no-such-app/" || true)
  if [ "$code" = 404 ]; then ok "unknown paths answer 404 (listener default)"; else warn "http://$alb_dns/idp-no-such-app/ answered ${code:-nothing}, expected 404 (DNS can take a few minutes after apply)"; fi
fi

# ---------------------------------------------------------------- IAM
step "IAM"
profile=$(tf_out node_host_instance_profile)
if idp_aws iam get-instance-profile --instance-profile-name "$profile" >/dev/null 2>&1; then ok "instance profile $profile"; else fail "instance profile $profile: not found"; fi

boundary=$(tf_out apps_boundary_arn)
if idp_aws iam get-policy --policy-arn "$boundary" >/dev/null 2>&1; then ok "permissions boundary ${boundary##*/}"; else fail "permissions boundary ${boundary##*/}: not found"; fi

oidc=$(idp_aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$(tf_out github_oidc_provider_arn)" \
  --query 'ClientIDList' --output text 2>/dev/null)
if [ "$oidc" = sts.amazonaws.com ]; then ok "GitHub OIDC provider (audience sts.amazonaws.com)"; else fail "GitHub OIDC provider: ${oidc:-not found}"; fi

# ---------------------------------------------------------------- guardrails (D22)
# Simulate the operator role's policy: what it must and must not be able to do.
step "Guardrails (IAM policy simulation of the operator role)"
operator=$(tf_out operator_role_arn)
docp=$(tf_out document_prefix)
instance_arn="arn:aws:ec2:$region:$account:instance/i-0123456789abcdef0"

# expect DECISION ACTION RESOURCE [TAG_VALUE] DESCRIPTION
expect() {
  local want=$1 action=$2 resource=$3 tag=$4 what=$5 got ctx=()
  [ -n "$tag" ] && ctx=(--context-entries "ContextKeyName=ssm:resourceTag/idp:role,ContextKeyValues=$tag,ContextKeyType=string")
  got=$(idp_aws iam simulate-principal-policy --policy-source-arn "$operator" --action-names "$action" \
    --resource-arns "$resource" ${ctx[@]+"${ctx[@]}"} --query 'EvaluationResults[0].EvalDecision' --output text 2>/dev/null)
  case $want:$got in
    allowed:allowed) ok "can $what" ;;
    denied:implicitDeny|denied:explicitDeny) ok "cannot $what" ;;
    *) fail "$what: expected $want, got ${got:-error}" ;;
  esac
}
expect allowed ssm:SendCommand "arn:aws:ssm:$region:$account:document/$docp-Inspect" "" "run $docp-Inspect"
expect denied  ssm:SendCommand "arn:aws:ssm:$region::document/AWS-RunShellScript" "" "run AWS-RunShellScript (free-form shell)"
expect allowed ssm:SendCommand "$instance_arn" node-host "send commands to an idp:role=node-host instance"
expect denied  ssm:SendCommand "$instance_arn" nat "send commands to the NAT instance (idp:role=nat)"
expect denied  ssm:SendCommand "$instance_arn" "" "send commands to an untagged instance"
expect denied  ssm:StartSession "$instance_arn" node-host "open a shell session (ssm:StartSession)"

# ---------------------------------------------------------------- SSM Documents
step "SSM Documents"
for doc in $(tf_out ssm_documents); do
  s=$(idp_aws ssm describe-document --name "$doc" --query 'Document.Status' --output text 2>/dev/null)
  if [ "$s" = Active ]; then ok "$doc active"; else fail "$doc: ${s:-not found}"; fi
done

# ---------------------------------------------------------------- budget
step "Cost guard"
budget=$(tf_out budget_name)
if [ -z "$budget" ]; then
  warn "no budget (BUDGET_MONTHLY_USD=0); you won't get cost alerts"
elif lim=$(idp_aws budgets describe-budget --account-id "$account" --budget-name "$budget" \
  --query 'Budget.BudgetLimit.Amount' --output text 2>/dev/null); then
  ok "budget $budget: ${lim%%.*} USD/month, alerts at 80% actual and 100% forecast"
else
  fail "budget $budget: not found"
fi

# ---------------------------------------------------------------- summary
printf '\n'
if [ "$IDP_FAILS" -gt 0 ]; then
  printf '%s%d problem(s), %d warning(s).%s\n' "$_c_red" "$IDP_FAILS" "$IDP_WARNS" "$_c_off"
  exit 1
fi
printf '%sPlatform infrastructure OK%s (%d warning(s)).\n' "$_c_grn" "$_c_off" "$IDP_WARNS"
