# Shared AWS infrastructure for the IDP (M0.3). One `terraform apply` here
# creates everything; `bash scripts/teardown.sh` removes all of it again.

data "aws_availability_zones" "available" {
  state = "available"
  filter {
    name   = "opt-in-status"
    values = ["opt-in-not-required"]
  }
}

locals {
  azs = slice(sort(data.aws_availability_zones.available.names), 0, local.az_count)
}

# ---------------------------------------------------------------- S3
module "state_backend" {
  source = "./modules/s3_bucket"

  name          = "${local.prefix}-tfstate-${local.account_id}-${local.region}"
  purpose       = "Terraform state of the per-server and per-app stacks"
  force_destroy = local.force_destroy_buckets
  # Keep old state versions for 90 days so a bad apply can be rolled back.
  noncurrent_version_days = 90
}

module "artifacts" {
  source = "./modules/s3_bucket"

  name                    = "${local.prefix}-artifacts-${local.account_id}-${local.region}"
  purpose                 = "Build artifacts uploaded by CI and deployed to servers - D18"
  force_destroy           = local.force_destroy_buckets
  noncurrent_version_days = 7
  expire_days             = local.artifact_retention_days
}

# Backups of deleted apps (code and configuration), kept BACKUP_RETENTION_DAYS (default 10).
module "backups" {
  source = "./modules/s3_bucket"

  name                    = "${local.prefix}-backups-${local.account_id}-${local.region}"
  purpose                 = "Backups of deleted apps expire after the retention period - D33"
  force_destroy           = local.force_destroy_buckets
  noncurrent_version_days = 1
  expire_days             = local.backup_retention_days
}

# ---------------------------------------------------------------- network (D21)
module "network" {
  source = "./modules/network"

  name     = local.prefix
  vpc_cidr = local.vpc_cidr
  azs      = local.azs
}

module "nat_instance" {
  source = "./modules/nat_instance"
  count  = local.nat_mode == "instance" ? 1 : 0

  name                   = local.prefix
  vpc_id                 = module.network.vpc_id
  vpc_cidr               = local.vpc_cidr
  subnet_id              = module.network.public_subnet_ids[local.nat_az_index]
  private_route_table_id = module.network.private_route_table_id
  instance_type          = local.nat_instance_type
  internet_route_id      = module.network.internet_route_id
}

module "nat_gateway" {
  source = "./modules/nat_gateway"
  count  = local.nat_mode == "gateway" ? 1 : 0

  name                   = local.prefix
  subnet_id              = module.network.public_subnet_ids[local.nat_az_index]
  private_route_table_id = module.network.private_route_table_id
  internet_route_id      = module.network.internet_route_id
}

# ---------------------------------------------------------------- shared ALB (D2, D23)
module "alb" {
  source = "./modules/alb"
  count  = local.alb_enabled ? 1 : 0

  name              = local.prefix
  vpc_id            = module.network.vpc_id
  vpc_cidr          = local.vpc_cidr
  public_subnet_ids = module.network.public_subnet_ids
  ingress_cidrs     = local.ingress_cidrs
}

# ---------------------------------------------------------------- IAM
module "node_host" {
  source = "./modules/node_host"

  name          = local.prefix
  artifacts_arn = module.artifacts.arn
  # Path in Parameter Store for apps' runtime settings: /<prefix>/apps/<app>/<env>/<NAME>
  parameter_arn = "arn:aws:ssm:${local.region}:${local.account_id}:parameter/${local.prefix}/apps"
}

module "platform_iam" {
  source = "./modules/platform_iam"

  name            = local.prefix
  account_id      = local.account_id
  region          = local.region
  document_prefix = local.document_prefix
  artifacts_arn   = module.artifacts.arn
}

module "github_oidc" {
  source = "./modules/github_oidc"
}

# ---------------------------------------------------------------- the platform host (D36)
module "platform_host" {
  source = "./modules/platform_host"
  count  = local.platform_host_enabled ? 1 : 0

  name              = local.prefix
  account_id        = local.account_id
  region            = local.region
  vpc_id            = module.network.vpc_id
  subnet_id         = module.network.private_subnet_ids[0]
  instance_type     = local.platform_instance_type
  operator_role_arn = module.platform_iam.operator_role_arn
  apps_boundary_arn = module.platform_iam.apps_boundary_arn
}

module "platform_route" {
  source = "./modules/platform_route"
  count  = local.platform_host_enabled && local.alb_enabled && length(local.platform_ingress_cidrs) > 0 ? 1 : 0

  name                       = local.prefix
  vpc_id                     = module.network.vpc_id
  alb_arn                    = module.alb[0].arn
  alb_security_group_id      = module.alb[0].security_group_id
  platform_security_group_id = module.platform_host[0].security_group_id
  platform_instance_id       = module.platform_host[0].instance_id
  ingress_cidrs              = local.platform_ingress_cidrs
}

# What the scripts on the platform host need to know about this stack (no secrets).
# scripts/lib/common.sh reads it as terraform/.outputs.json when there is no local state.
resource "aws_ssm_parameter" "root_outputs" {
  count = local.platform_host_enabled ? 1 : 0

  name = "/${local.prefix}/platform/root-outputs"
  type = "String"
  value = jsonencode({
    name_prefix                = local.prefix
    account_id                 = local.account_id
    region                     = local.region
    state_bucket               = module.state_backend.name
    artifacts_bucket           = module.artifacts.name
    backups_bucket             = module.backups.name
    document_prefix            = local.document_prefix
    operator_role_arn          = module.platform_iam.operator_role_arn
    vpc_id                     = module.network.vpc_id
    public_subnet_ids          = module.network.public_subnet_ids
    private_subnet_ids         = module.network.private_subnet_ids
    node_host_instance_profile = module.node_host.instance_profile_name
    alb_dns_name               = try(module.alb[0].dns_name, null)
    platform_public            = length(module.platform_route) > 0
  })
}

# ---------------------------------------------------------------- SSM Documents
module "ssm_documents" {
  source = "./modules/ssm_documents"

  documents = {
    "${local.document_prefix}-Inspect" = {
      description     = "IDP: read-only report of a node host (OS, disk, memory, Node, PM2, Nginx, releases)"
      script          = file("${path.root}/../scripts/ssm/inspect.sh")
      timeout_seconds = 60
    }
    "${local.document_prefix}-BootstrapHost" = {
      description     = "IDP: install Node.js (NodeMajor), PM2 and Nginx and prepare /var/www/idp for many apps. Safe to re-run."
      script          = file("${path.root}/../scripts/ssm/bootstrap-host.sh")
      timeout_seconds = 900
      parameters = {
        NodeMajor = {
          type           = "String"
          description    = "Node.js major version for this server (D29: one per server)"
          allowedPattern = "^(22|24|26)$"
          default        = "24"
        }
      }
    }
    "${local.document_prefix}-DeployRelease" = {
      description     = "IDP: deploy s3://<artifacts>/<app>/<env>/<sha>.tgz to releases/<sha>, switch current, reload PM2, route /<app>/ in Nginx; rolls back if unhealthy"
      script          = replace(replace(file("${path.root}/../scripts/ssm/deploy-release.sh"), "__ARTIFACTS_BUCKET__", module.artifacts.name), "__PARAM_PREFIX__", "/${local.prefix}/apps")
      timeout_seconds = 600
      parameters = {
        AppName  = { type = "String", description = "App name and URL path segment", allowedPattern = "^[a-z][a-z0-9-]{1,18}[a-z0-9]$" }
        Env      = { type = "String", description = "Environment, e.g. dev", allowedPattern = "^[a-z][a-z0-9-]{1,14}$" }
        Sha      = { type = "String", description = "Artifact id (content hash)", allowedPattern = "^[0-9a-f]{7,64}$" }
        Port     = { type = "String", description = "The app's port on this server (1024-65535)", allowedPattern = "^[1-9][0-9]{3,4}$" }
        MemoryMb = { type = "String", description = "PM2 memory limit in MB", allowedPattern = "^[1-9][0-9]{1,4}$" }
      }
    }
    "${local.document_prefix}-RemoveApp" = {
      description     = "IDP: remove an app from this server: PM2 process, Nginx route and /var/www/idp/<app>. Safe to re-run."
      script          = file("${path.root}/../scripts/ssm/remove-app.sh")
      timeout_seconds = 120
      parameters = {
        AppName = { type = "String", description = "App name", allowedPattern = "^[a-z][a-z0-9-]{1,18}[a-z0-9]$" }
      }
    }
    "${local.document_prefix}-PlatformSetup" = {
      description     = "IDP: install or update the IDP itself on the platform host (code at PlatformRef, database, API, worker, web, monitoring). Safe to re-run."
      script          = file("${path.root}/../scripts/ssm/platform-setup.sh")
      timeout_seconds = 1800
      parameters = {
        PlatformRef  = { type = "String", description = "Git tag or branch of the platform repo to run", allowedPattern = "^[A-Za-z0-9._/-]{1,60}$", default = "main" }
        PlatformRepo = { type = "String", description = "owner/name of the platform repo", allowedPattern = "^[A-Za-z0-9._-]{1,40}/[A-Za-z0-9._-]{1,100}$" }
        ConfigParam  = { type = "String", description = "Parameter Store prefix holding the platform's config", allowedPattern = "^/[a-z0-9-]{1,30}/platform$" }
      }
    }
    "${local.document_prefix}-AppLogs" = {
      description     = "IDP: print the last lines of an app's PM2 logs (read-only)"
      script          = file("${path.root}/../scripts/ssm/app-logs.sh")
      timeout_seconds = 60
      parameters = {
        AppName = { type = "String", description = "App name", allowedPattern = "^[a-z][a-z0-9-]{1,18}[a-z0-9]$" }
        Lines   = { type = "String", description = "Lines per stream (10-500)", allowedPattern = "^[1-9][0-9]{1,2}$", default = "100" }
      }
    }
    "${local.document_prefix}-Rollback" = {
      description     = "IDP: switch an app's current symlink back to an earlier release and reload PM2"
      script          = file("${path.root}/../scripts/ssm/rollback.sh")
      timeout_seconds = 120
      parameters = {
        AppName = { type = "String", description = "App name", allowedPattern = "^[a-z][a-z0-9-]{1,18}[a-z0-9]$" }
        ToSha   = { type = "String", description = "Release id on the server, or previous", allowedPattern = "^([0-9a-f]{7,64}|previous)$", default = "previous" }
      }
    }
  }
}

# ---------------------------------------------------------------- cost guard
resource "aws_budgets_budget" "monthly" {
  count = local.budget_usd > 0 ? 1 : 0

  name         = "${local.prefix}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(local.budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  # Whole account, not just tagged resources: any surprise cost should alert.
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = sensitive([local.budget_email])
  }
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = sensitive([local.budget_email])
  }

  depends_on = [terraform_data.config_check]
}
