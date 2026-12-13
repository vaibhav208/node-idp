# The host that runs the IDP itself (D26, D36): one EC2 instance in a private
# subnet, no inbound ports, no SSH, no keys. It is reached through SSM (port
# forwarding) and managed by the IDP-PlatformSetup document. Its instance role
# lets the platform's Terraform runner and scripts manage the IDP's servers
# and apps (see the policy notes below).

variable "name" {
  description = "Name prefix (idp)."
  type        = string
}

variable "account_id" {
  type = string
}

variable "region" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_id" {
  description = "A private subnet."
  type        = string
}

variable "instance_type" {
  type    = string
  default = "t3.small"
}

variable "root_volume_gb" {
  type    = number
  default = 30
}

variable "operator_role_arn" {
  description = "Role the platform assumes to run SSM documents on node hosts (D22)."
  type        = string
}

variable "apps_boundary_arn" {
  description = "Permissions boundary every app deploy role must carry."
  type        = string
}

data "aws_ec2_instance_type" "this" {
  instance_type = var.instance_type
}

locals {
  arch = contains(data.aws_ec2_instance_type.this.supported_architectures, "arm64") ? "arm64" : "x86_64"
  idp  = "arn:aws:iam::${var.account_id}"
}

data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-${local.arch}"
}

# ---------------------------------------------------------------- IAM
data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  name               = "${var.name}-platform"
  path               = "/idp/"
  assume_role_policy = data.aws_iam_policy_document.trust.json
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# The runner creates and destroys servers (EC2), routes (ELB), buckets' objects,
# SSM documents' runs and Parameter Store entries. PowerUserAccess is everything
# except IAM and Organizations; IAM is added below, limited to the /idp/ paths.
# This is deliberately broad: it is the platform's own control plane (D36).
resource "aws_iam_role_policy_attachment" "power_user" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/PowerUserAccess"
}

data "aws_iam_policy_document" "iam_scoped" {
  # Deploy roles for apps: only under /idp/apps/ and only with the boundary.
  statement {
    sid       = "CreateAppRolesWithBoundary"
    actions   = ["iam:CreateRole"]
    resources = ["${local.idp}:role/idp/apps/*"]
    condition {
      test     = "StringEquals"
      variable = "iam:PermissionsBoundary"
      values   = [var.apps_boundary_arn]
    }
  }
  statement {
    sid = "ManageAppRoles"
    actions = [
      "iam:DeleteRole", "iam:GetRole", "iam:UpdateRole", "iam:UpdateAssumeRolePolicy",
      "iam:PutRolePolicy", "iam:DeleteRolePolicy", "iam:GetRolePolicy",
      "iam:AttachRolePolicy", "iam:DetachRolePolicy", "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies", "iam:ListInstanceProfilesForRole",
      "iam:TagRole", "iam:UntagRole", "iam:ListRoleTags", "iam:PassRole",
    ]
    resources = ["${local.idp}:role/idp/*"]
  }
  statement {
    sid       = "ReadIamForPlans"
    actions   = ["iam:Get*", "iam:List*"]
    resources = ["*"]
  }
  # Servers use the shared node-host instance profile (created by the root stack).
  statement {
    sid       = "PassNodeHostRole"
    actions   = ["iam:PassRole"]
    resources = ["${local.idp}:role/idp/*"]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ec2.amazonaws.com"]
    }
  }
  statement {
    sid       = "AssumeOperator"
    actions   = ["sts:AssumeRole"]
    resources = [var.operator_role_arn]
  }
}

resource "aws_iam_role_policy" "iam_scoped" {
  name   = "idp-platform-iam"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.iam_scoped.json
}

resource "aws_iam_instance_profile" "this" {
  name = "${var.name}-platform"
  path = "/idp/"
  role = aws_iam_role.this.name
}

# ---------------------------------------------------------------- network + instance
resource "aws_security_group" "this" {
  name        = "${var.name}-platform"
  description = "IDP platform host: no inbound, all outbound"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.name}-platform" }
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.this.id
  description       = "Packages, GitHub, AWS APIs, container images"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_instance" "this" {
  ami                         = data.aws_ssm_parameter.al2023.insecure_value
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = [aws_security_group.this.id]
  iam_instance_profile        = aws_iam_instance_profile.this.name
  associate_public_ip_address = false

  credit_specification {
    cpu_credits = "standard"
  }

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.root_volume_gb
    encrypted   = true
  }

  tags = {
    Name       = "${var.name}-platform"
    "idp:role" = "platform"
  }

  lifecycle {
    ignore_changes = [ami]
  }

  depends_on = [aws_iam_role_policy_attachment.ssm_core]
}

output "security_group_id" {
  value = aws_security_group.this.id
}

output "instance_id" {
  value = aws_instance.this.id
}

output "role_arn" {
  value = aws_iam_role.this.arn
}
