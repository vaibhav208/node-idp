# Instance role and profile for every node host: SSM agent access (no SSH,
# no inbound ports) and read access to the artifacts bucket (D18) and to the apps' runtime settings in Parameter Store (D34).

variable "name" {
  type = string
}

variable "artifacts_arn" {
  type = string
}

variable "parameter_arn" {
  description = "ARN prefix of the Parameter Store path holding apps' runtime settings, e.g. arn:aws:ssm:<region>:<account>:parameter/idp/apps"
  type        = string
}

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  name               = "${var.name}-node-host"
  path               = "/idp/"
  description        = "IDP node hosts: SSM managed instance + read build artifacts"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "artifacts_read" {
  statement {
    sid       = "ReadArtifacts"
    actions   = ["s3:GetObject"]
    resources = ["${var.artifacts_arn}/*"]
  }
}

resource "aws_iam_role_policy" "artifacts_read" {
  name   = "artifacts-read"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.artifacts_read.json
}

# Runtime settings of the apps (Parameter Store, secrets encrypted with the default
# AWS-managed key): read at deploy time by IDP-DeployRelease, never written from a server.
data "aws_iam_policy_document" "runtime_config_read" {
  statement {
    sid       = "ReadAppRuntimeConfig"
    actions   = ["ssm:GetParametersByPath", "ssm:GetParameters", "ssm:GetParameter"]
    resources = [var.parameter_arn, "${var.parameter_arn}/*"]
  }
}

resource "aws_iam_role_policy" "runtime_config_read" {
  name   = "runtime-config-read"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.runtime_config_read.json
}

resource "aws_iam_instance_profile" "this" {
  name = "${var.name}-node-host"
  path = "/idp/"
  role = aws_iam_role.this.name
}

output "role_arn" {
  value = aws_iam_role.this.arn
}

output "instance_profile_name" {
  value = aws_iam_instance_profile.this.name
}
