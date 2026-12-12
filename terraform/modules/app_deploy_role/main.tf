# One IAM role per app environment, assumed by GitHub Actions through OIDC
# (D15, D19). Only the platform's reusable node-deploy.yml, released under a
# modules-v* tag, running for this exact repo (by immutable IDs) in this exact
# GitHub environment, can assume it. Path /idp/apps/, capped by the
# permissions boundary <prefix>-apps-boundary.
#
# It may: upload artifacts to s3://<artifacts>/<app>/<env>/, run the
# <PREFIX>-DeployRelease document on the app's server only, and read results.

variable "prefix" {
  type = string
}

variable "account_id" {
  type = string
}

variable "region" {
  type = string
}

variable "app" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,18}[a-z0-9]$", var.app))
    error_message = "app: 3-20 characters of a-z, 0-9 and '-'."
  }
}

variable "environment" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,14}$", var.environment))
    error_message = "environment: 2-15 characters of a-z, 0-9 and '-', starting with a letter."
  }
}

variable "server" {
  description = "idp:server tag of the server the app runs on."
  type        = string
}

variable "github_org" {
  type = string
}

variable "github_org_id" {
  type = number
}

variable "github_repo" {
  type = string
}

variable "github_repo_id" {
  type = number
}

variable "platform_repo" {
  description = "owner/name of the repo holding node-deploy.yml (GITHUB_PLATFORM_REPO)."
  type        = string
  validation {
    condition     = can(regex("^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$", var.platform_repo))
    error_message = "platform_repo must be owner/name."
  }
}

variable "oidc_provider_arn" {
  type = string
}

variable "artifacts_bucket" {
  type = string
}

variable "document_prefix" {
  type = string
}

variable "boundary_arn" {
  type = string
}

locals {
  # Repo-level OIDC template: use_default=false, keys repo, context,
  # job_workflow_ref. The repo claim carries immutable IDs, so a renamed or
  # recreated repo/org with the same name can't assume the role (D19).
  subject = join(":", [
    "repo", "${var.github_org}@${var.github_org_id}/${var.github_repo}@${var.github_repo_id}",
    "environment", var.environment,
    "job_workflow_ref", "${var.platform_repo}/.github/workflows/node-deploy.yml@refs/tags/modules-v*",
  ])
  role_name = "${var.prefix}-deploy-${var.app}-${var.environment}"
}

data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [var.oidc_provider_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [local.subject]
    }
  }
}

data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "UploadOwnArtifacts"
    actions   = ["s3:PutObject"]
    resources = ["arn:aws:s3:::${var.artifacts_bucket}/${var.app}/${var.environment}/*"]
  }
  statement {
    sid       = "RunDeployDocument"
    actions   = ["ssm:SendCommand"]
    resources = ["arn:aws:ssm:${var.region}:${var.account_id}:document/${var.document_prefix}-DeployRelease"]
  }
  statement {
    sid       = "OnOwnServerOnly"
    actions   = ["ssm:SendCommand"]
    resources = ["arn:aws:ec2:${var.region}:${var.account_id}:instance/*"]
    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/idp:role"
      values   = ["node-host"]
    }
    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/idp:server"
      values   = [var.server]
    }
  }
  statement {
    sid       = "ReadResults"
    actions   = ["ssm:GetCommandInvocation", "ssm:ListCommandInvocations", "ec2:DescribeInstances"]
    resources = ["*"]
  }
}

resource "aws_iam_role" "this" {
  name                 = local.role_name
  path                 = "/idp/apps/"
  description          = "GitHub OIDC deploy role: ${var.github_org}/${var.github_repo} env ${var.environment}"
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  permissions_boundary = var.boundary_arn
  max_session_duration = 3600
}

resource "aws_iam_role_policy" "deploy" {
  name   = "deploy"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.deploy.json
}

output "role_arn" {
  value = aws_iam_role.this.arn
}

output "subject" {
  value = local.subject
}
