# Read by scripts/verify-platform.sh, scripts/teardown.sh and (M0.4a) scripts/tf.sh.

output "name_prefix" {
  value = local.prefix
}

output "account_id" {
  value = local.account_id
}

output "region" {
  value = local.region
}

output "state_bucket" {
  description = "S3 bucket for per-server state: key stacks/<stack>/<name>.tfstate, use_lockfile = true"
  value       = module.state_backend.name
}

output "artifacts_bucket" {
  value = module.artifacts.name
}

output "backups_bucket" {
  value = module.backups.name
}

output "vpc_id" {
  value = module.network.vpc_id
}

output "availability_zones" {
  value = local.azs
}

output "public_subnet_ids" {
  value = module.network.public_subnet_ids
}

output "private_subnet_ids" {
  value = module.network.private_subnet_ids
}

output "private_route_table_id" {
  value = module.network.private_route_table_id
}

output "nat_mode" {
  value = local.nat_mode
}

output "nat_instance_id" {
  value = try(module.nat_instance[0].instance_id, null)
}

output "nat_gateway_id" {
  value = try(module.nat_gateway[0].nat_gateway_id, null)
}

output "node_host_instance_profile" {
  value = module.node_host.instance_profile_name
}

output "node_host_role_arn" {
  value = module.node_host.role_arn
}

output "operator_role_arn" {
  value = module.platform_iam.operator_role_arn
}

output "apps_boundary_arn" {
  value = module.platform_iam.apps_boundary_arn
}

output "github_oidc_provider_arn" {
  value = module.github_oidc.arn
}

output "ssm_documents" {
  value = module.ssm_documents.names
}

output "document_prefix" {
  value = local.document_prefix
}

output "budget_name" {
  value = try(aws_budgets_budget.monthly[0].name, null)
}

output "alb_dns_name" {
  description = "Apps are reached at http://<this>/<app>/ (D23)"
  value       = try(module.alb[0].dns_name, null)
}

output "alb_listener_arn" {
  value = try(module.alb[0].listener_arn, null)
}

output "alb_security_group_id" {
  value = try(module.alb[0].security_group_id, null)
}

output "platform_instance_id" {
  description = "The instance that runs the IDP itself (null when PLATFORM_HOST_ENABLED is false)"
  value       = try(module.platform_host[0].instance_id, null)
}

output "platform_url" {
  description = "Where the IDP UI answers through the ALB (null when PLATFORM_INGRESS_CIDRS is empty)"
  value       = length(module.platform_route) > 0 ? "http://${module.alb[0].dns_name}:8080" : null
}
