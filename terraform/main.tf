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
