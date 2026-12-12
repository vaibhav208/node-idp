# Operator role and the permissions boundary for per-app deploy roles (D15, D22).
#
# - Operator role: what a human (or, later, the platform) uses to run IDP SSM
#   Documents on servers. It can run only <PREFIX>-* documents, only on
#   instances tagged idp:role=node-host, and cannot open shell sessions.
# - <prefix>-apps-boundary: the most any /idp/apps/ deploy role may ever do,
#   whatever policy is attached to it later.

variable "name" {
  type = string
}

variable "account_id" {
  type = string
}

variable "region" {
  type = string
}

variable "document_prefix" {
  type = string
}

variable "artifacts_arn" {
  type = string
}

locals {
  idp_documents = "arn:aws:ssm:${var.region}:${var.account_id}:document/${var.document_prefix}-*"
  instances     = "arn:aws:ec2:${var.region}:${var.account_id}:instance/*"
}

# Statements shared by the operator role and the apps boundary.
data "aws_iam_policy_document" "run_idp_documents" {
  statement {
    sid       = "RunIdpDocuments"
    actions   = ["ssm:SendCommand"]
    resources = [local.idp_documents]
  }
  statement {
    sid       = "OnNodeHostsOnly"
    actions   = ["ssm:SendCommand"]
    resources = [local.instances]
    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/idp:role"
      values   = ["node-host"]
    }
  }
  statement {
    sid = "ReadCommandResults"
    actions = [
      "ssm:GetCommandInvocation",
      "ssm:ListCommandInvocations",
      "ssm:ListCommands",
      "ssm:DescribeInstanceInformation",
      "ec2:DescribeInstances",
    ]
    resources = ["*"]
  }
}

# ---------------------------------------------------------------- operator role
data "aws_iam_policy_document" "operator_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${var.account_id}:root"]
    }
  }
}

data "aws_iam_policy_document" "operator" {
  source_policy_documents = [data.aws_iam_policy_document.run_idp_documents.json]

  statement {
    sid       = "CancelOwnCommands"
    actions   = ["ssm:CancelCommand"]
    resources = ["*"]
  }
  statement {
    sid       = "ReadIdpDocuments"
    actions   = ["ssm:DescribeDocument", "ssm:GetDocument", "ssm:ListDocumentVersions"]
    resources = [local.idp_documents]
  }
  statement {
    sid       = "ListDocuments"
    actions   = ["ssm:ListDocuments"]
    resources = ["*"]
  }
}

resource "aws_iam_role" "operator" {
  name                 = "${var.name}-operator"
  path                 = "/idp/"
  description          = "Run IDP SSM Documents on idp:role=node-host instances only"
  assume_role_policy   = data.aws_iam_policy_document.operator_trust.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy" "operator" {
  name   = "run-idp-documents"
  role   = aws_iam_role.operator.id
  policy = data.aws_iam_policy_document.operator.json
}

# ---------------------------------------------------------------- apps boundary
data "aws_iam_policy_document" "apps_boundary" {
  source_policy_documents = [data.aws_iam_policy_document.run_idp_documents.json]

  # Each app role's own policy narrows this to s3://<artifacts>/<app>/<env>/.
  statement {
    sid       = "ArtifactsReadWrite"
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${var.artifacts_arn}/*"]
  }
}

resource "aws_iam_policy" "apps_boundary" {
  name        = "${var.name}-apps-boundary"
  path        = "/idp/"
  description = "Permissions boundary for /idp/apps/ deploy roles (D15)"
  policy      = data.aws_iam_policy_document.apps_boundary.json
}

output "operator_role_arn" {
  value = aws_iam_role.operator.arn
}

output "apps_boundary_arn" {
  value = aws_iam_policy.apps_boundary.arn
}
