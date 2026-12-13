# Configuration comes from the repo's .env, so there is no tfvars file for this
# root. Parsing follows the same rules as scripts/lib/common.sh (env_get):
# optional `export `, surrounding quotes, CRLF line endings, ` # comment` after
# unquoted values, last occurrence wins, empty values count as unset.
#
# The whole file is read as a sensitive value, and only the non-secret keys
# listed in local.public_keys are made visible. Secrets (the AWS secret key)
# stay sensitive, so they never appear in plans, errors or outputs.

variable "platform_ingress_cidrs" {
  description = "Overrides PLATFORM_INGRESS_CIDRS (scripts/idp-up.sh resolves `auto` to this machine's address)."
  type        = list(string)
  default     = null
}

variable "env_file" {
  description = "Path to the IDP .env file. Leave unset to use the repo root's .env."
  type        = string
  default     = null
}

locals {
  env_path = coalesce(var.env_file, "${path.root}/../.env")
  env_text = sensitive(replace(try(file(local.env_path), ""), "\r", ""))

  env_lines = [
    for line in split("\n", local.env_text) :
    regex("^[[:space:]]*(?:export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$", line)
    if can(regex("^[[:space:]]*(?:export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=", line))
  ]

  # KEY => [values in file order]; the value rules match env_get.
  env_values = {
    for m in local.env_lines : m[0] => (
      startswith(m[1], "\"") ? regex("^\"([^\"]*)", m[1])[0] :
      startswith(m[1], "'") ? regex("^'([^']*)", m[1])[0] :
      startswith(m[1], "#") ? "" :
      trimspace(regex("^(.*?)(?:[[:space:]]+#.*)?$", m[1])[0])
    )...
  }
  env_set = { for k, v in local.env_values : k => v[length(v) - 1] if v[length(v) - 1] != "" }

  public_keys = [
    "IDP_NAME_PREFIX", "AWS_AUTH_METHOD", "AWS_ACCOUNT_ID", "AWS_REGION", "AWS_PROFILE", "AWS_ACCESS_KEY_ID",
    "VPC_CIDR", "AZ_COUNT", "NAT_MODE", "NAT_INSTANCE_TYPE", "NAT_AZ_INDEX", "ALB_ENABLED", "INGRESS_CIDRS",
    "PLATFORM_HOST_ENABLED", "PLATFORM_INSTANCE_TYPE", "PLATFORM_INGRESS_CIDRS", "FORCE_DESTROY_BUCKETS", "ARTIFACT_RETENTION_DAYS", "BACKUP_RETENTION_DAYS", "BUDGET_MONTHLY_USD", "BUDGET_ALERT_EMAIL",
  ]

  # Defaults match .env.example.
  defaults = {
    IDP_NAME_PREFIX         = "idp"
    AWS_AUTH_METHOD         = "keys"
    AWS_PROFILE             = "idp"
    VPC_CIDR                = "10.42.0.0/16"
    AZ_COUNT                = "2"
    NAT_MODE                = "instance"
    NAT_INSTANCE_TYPE       = "t4g.micro"
    NAT_AZ_INDEX            = "0"
    ALB_ENABLED             = "true"
    PLATFORM_HOST_ENABLED   = "false"
    PLATFORM_INSTANCE_TYPE  = "t3.small"
    FORCE_DESTROY_BUCKETS   = "true"
    ARTIFACT_RETENTION_DAYS = "90"
    BACKUP_RETENTION_DAYS   = "10"
    BUDGET_MONTHLY_USD      = "10"
  }

  # Values parsed from a sensitive string are marked one by one, so each public
  # value is unmarked individually (and the map itself, whose shape depends on
  # which keys are present).
  cfg = merge(local.defaults, nonsensitive({
    for k in local.public_keys : k => nonsensitive(local.env_set[k]) if contains(keys(local.env_set), k)
  }))
  aws_secret_access_key = lookup(local.env_set, "AWS_SECRET_ACCESS_KEY", null)

  prefix                  = local.cfg.IDP_NAME_PREFIX
  account_id              = lookup(local.cfg, "AWS_ACCOUNT_ID", "")
  region                  = lookup(local.cfg, "AWS_REGION", "")
  use_keys                = local.cfg.AWS_AUTH_METHOD == "keys"
  vpc_cidr                = local.cfg.VPC_CIDR
  az_count                = try(tonumber(local.cfg.AZ_COUNT), 0)
  nat_mode                = local.cfg.NAT_MODE
  nat_instance_type       = local.cfg.NAT_INSTANCE_TYPE
  nat_az_index            = try(tonumber(local.cfg.NAT_AZ_INDEX), -1)
  alb_enabled             = lower(local.cfg.ALB_ENABLED) == "true"
  platform_host_enabled   = lower(local.cfg.PLATFORM_HOST_ENABLED) == "true"
  platform_instance_type  = local.cfg.PLATFORM_INSTANCE_TYPE
  platform_ingress_cidrs  = var.platform_ingress_cidrs != null ? var.platform_ingress_cidrs : [for c in split(",", lookup(local.cfg, "PLATFORM_INGRESS_CIDRS", "")) : trimspace(c) if can(cidrhost(trimspace(c), 0))]
  ingress_cidrs           = compact([for c in split(",", lookup(local.cfg, "INGRESS_CIDRS", "")) : trimspace(c)])
  force_destroy_buckets   = lower(local.cfg.FORCE_DESTROY_BUCKETS) == "true"
  artifact_retention_days = try(tonumber(local.cfg.ARTIFACT_RETENTION_DAYS), 0)
  backup_retention_days   = try(tonumber(local.cfg.BACKUP_RETENTION_DAYS), 0)
  budget_usd              = try(tonumber(local.cfg.BUDGET_MONTHLY_USD), -1)
  budget_email            = lookup(local.cfg, "BUDGET_ALERT_EMAIL", "")

  # SSM Document names may not start with "AWS" or "Amazon"; IDP-Inspect etc.
  document_prefix = upper(local.prefix)

  common_tags = {
    "idp:project"    = local.prefix
    "idp:managed-by" = "terraform"
    "idp:stack"      = "root"
  }
}

# Every check runs during `terraform plan`, before anything is created.
# Messages name the key, never its value.
resource "terraform_data" "config_check" {
  lifecycle {
    precondition {
      condition     = fileexists(local.env_path)
      error_message = "No .env found. From the repo root: cp .env.example .env && nano .env"
    }
    precondition {
      condition     = can(regex("^[a-z][a-z0-9-]{1,10}[a-z0-9]$", local.prefix))
      error_message = "IDP_NAME_PREFIX must be 3-12 characters of a-z, 0-9 and '-', starting with a letter."
    }
    precondition {
      condition     = can(regex("^[0-9]{12}$", local.account_id))
      error_message = "AWS_ACCOUNT_ID must be the 12-digit account ID."
    }
    precondition {
      condition     = can(regex("^[a-z]{2}(-[a-z]+)+-[0-9]$", local.region))
      error_message = "AWS_REGION must be a region code such as ap-south-1."
    }
    precondition {
      condition     = contains(["keys", "profile"], local.cfg.AWS_AUTH_METHOD)
      error_message = "AWS_AUTH_METHOD must be keys or profile."
    }
    precondition {
      condition     = !local.use_keys || (can(regex("^AKIA[A-Z0-9]{16}$", local.cfg.AWS_ACCESS_KEY_ID)) && local.aws_secret_access_key != null)
      error_message = "AWS_AUTH_METHOD=keys needs AWS_ACCESS_KEY_ID (an IAM user key, AKIA...) and AWS_SECRET_ACCESS_KEY."
    }
    precondition {
      condition     = can(cidrnetmask(local.vpc_cidr)) && tonumber(split("/", local.vpc_cidr)[1]) >= 16 && tonumber(split("/", local.vpc_cidr)[1]) <= 24
      error_message = "VPC_CIDR must be an IPv4 CIDR from /16 to /24, e.g. 10.42.0.0/16."
    }
    precondition {
      condition     = local.az_count >= 2 && local.az_count <= 3
      error_message = "AZ_COUNT must be 2 or 3."
    }
    precondition {
      condition     = contains(["instance", "gateway", "none"], local.nat_mode)
      error_message = "NAT_MODE must be instance, gateway or none."
    }
    precondition {
      condition     = local.nat_az_index >= 0 && local.nat_az_index < local.az_count && floor(local.nat_az_index) == local.nat_az_index
      error_message = "NAT_AZ_INDEX must be 0 .. AZ_COUNT-1 (which AZ's public subnet holds the NAT)."
    }
    precondition {
      condition     = contains(["true", "false"], lower(local.cfg.ALB_ENABLED))
      error_message = "ALB_ENABLED must be true or false."
    }
    precondition {
      condition     = !local.alb_enabled || (length(local.ingress_cidrs) > 0 && alltrue([for c in local.ingress_cidrs : can(cidrnetmask(c))]))
      error_message = "ALB_ENABLED=true needs INGRESS_CIDRS: comma-separated IPv4 CIDRs, e.g. 0.0.0.0/0 or 203.0.113.10/32 (D23)."
    }
    precondition {
      condition     = contains(["true", "false"], lower(local.cfg.FORCE_DESTROY_BUCKETS))
      error_message = "FORCE_DESTROY_BUCKETS must be true or false."
    }
    precondition {
      condition     = local.backup_retention_days >= 1 && floor(local.backup_retention_days) == local.backup_retention_days
      error_message = "BACKUP_RETENTION_DAYS must be a whole number of days, 1 or more."
    }
    precondition {
      condition     = local.artifact_retention_days >= 1 && floor(local.artifact_retention_days) == local.artifact_retention_days
      error_message = "ARTIFACT_RETENTION_DAYS must be a whole number of days, 1 or more."
    }
    precondition {
      condition     = local.budget_usd >= 0
      error_message = "BUDGET_MONTHLY_USD must be a number >= 0 (0 = don't create a budget)."
    }
    precondition {
      condition     = local.budget_usd == 0 || can(regex("^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$", local.budget_email))
      error_message = "BUDGET_ALERT_EMAIL must be set (where AWS sends cost alerts), or set BUDGET_MONTHLY_USD=0 to skip the budget."
    }
  }
}
