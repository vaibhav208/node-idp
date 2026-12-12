# Per-app-environment stack: the GitHub OIDC deploy role (M0.4c, D15, D19,
# D28). A thin wrapper around ../../modules/app_deploy_role. Instance name
# (tf.sh -i) = <app>-<env>. Inputs in instances/<app>-<env>.tfvars.json, e.g.
#   { "app": "hello", "environment": "dev", "server": "web-1",
#     "github_repo": "hello-node", "github_repo_id": 123, "github_org_id": 456 }
# github_org and github_platform_repo come from .env through tf.sh.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74"
    }
  }

  backend "s3" {}
}

# ---------------------------------------------------------------- set by tf.sh
variable "prefix" {
  type = string
}

variable "account_id" {
  type = string
}

variable "region" {
  type = string
}

variable "name" {
  description = "Instance name (tf.sh -i): <app>-<env>."
  type        = string
}

variable "github_org" {
  description = "GITHUB_ORG from .env"
  type        = string
}

variable "github_platform_repo" {
  description = "GITHUB_PLATFORM_REPO from .env (owner/name)"
  type        = string
}

variable "document_prefix" {
  type = string
}

# ---------------------------------------------------------------- per app environment (tfvars.json)
variable "app" {
  type = string
}

variable "environment" {
  type = string
}

variable "server" {
  type = string
}

variable "github_repo" {
  type = string
}

variable "github_repo_id" {
  type = number
}

variable "github_org_id" {
  type = number
}

provider "aws" {
  region              = var.region
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      "idp:project"    = var.prefix
      "idp:managed-by" = "terraform"
      "idp:stack"      = "app-deploy-access"
      "idp:app"        = var.app
      "idp:env"        = var.environment
    }
  }
}

resource "terraform_data" "name_check" {
  lifecycle {
    precondition {
      condition     = var.name == "${var.app}-${var.environment}"
      error_message = "The instance name (tf.sh -i) must be <app>-<environment>."
    }
  }
}

# ---------------------------------------------------------------- shared infrastructure (root stack)
data "aws_iam_openid_connect_provider" "github" {
  url = "https://token.actions.githubusercontent.com"
}

data "aws_iam_policy" "boundary" {
  name        = "${var.prefix}-apps-boundary"
  path_prefix = "/idp/"
}

data "aws_s3_bucket" "artifacts" {
  bucket = "${var.prefix}-artifacts-${var.account_id}-${var.region}"
}

module "role" {
  source = "../../modules/app_deploy_role"

  prefix            = var.prefix
  account_id        = var.account_id
  region            = var.region
  app               = var.app
  environment       = var.environment
  server            = var.server
  github_org        = var.github_org
  github_org_id     = var.github_org_id
  github_repo       = var.github_repo
  github_repo_id    = var.github_repo_id
  platform_repo     = var.github_platform_repo
  oidc_provider_arn = data.aws_iam_openid_connect_provider.github.arn
  artifacts_bucket  = data.aws_s3_bucket.artifacts.id
  document_prefix   = var.document_prefix
  boundary_arn      = data.aws_iam_policy.boundary.arn
}

output "role_arn" {
  value = module.role.role_arn
}

output "subject" {
  description = "The OIDC sub claim the role accepts (D19)"
  value       = module.role.subject
}

output "artifacts_bucket" {
  value = data.aws_s3_bucket.artifacts.id
}
