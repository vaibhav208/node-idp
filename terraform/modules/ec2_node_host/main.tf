# One IDP node host: an EC2 instance that runs Node.js apps with PM2 behind
# Nginx (D2, D28, D29). Shared by every server: the per-server stack only
# passes inputs. No SSH key and no inbound ports by default; it is managed
# through SSM, and software is installed by the IDP-BootstrapHost document.

variable "name" {
  description = "Server name, unique per IDP (becomes the idp:server tag)."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,30}[a-z0-9]$", var.name))
    error_message = "name: 3-32 characters of a-z, 0-9 and '-', starting with a letter."
  }
}

variable "prefix" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_id" {
  description = "Private subnet for private_alb, public subnet for public_ip."
  type        = string
}

variable "placement" {
  description = "private_alb (default, no public IP) or public_ip (no Elastic IP), D2."
  type        = string
  validation {
    condition     = contains(["private_alb", "public_ip"], var.placement)
    error_message = "placement must be private_alb or public_ip."
  }
}

variable "instance_type" {
  type = string
}

variable "instance_profile" {
  type = string
}

variable "node_major" {
  description = "Node.js major version this server runs (D29: one per server)."
  type        = number
  validation {
    condition     = contains([22, 24, 26], var.node_major)
    error_message = "node_major must be 22, 24 or 26."
  }
}

variable "root_volume_gb" {
  type    = number
  default = 16
}

variable "http_ingress_cidrs" {
  description = "CIDRs allowed to reach port 80 (public_ip servers, D23)."
  type        = list(string)
  default     = []
}

variable "http_ingress_security_group_ids" {
  description = "Security groups allowed to reach port 80 (the shared ALB, M0.4b)."
  type        = list(string)
  default     = []
}

data "aws_ec2_instance_type" "this" {
  instance_type = var.instance_type
}

locals {
  arch = contains(data.aws_ec2_instance_type.this.supported_architectures, "arm64") ? "arm64" : "x86_64"
}

data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-${local.arch}"
}

resource "aws_security_group" "this" {
  name        = "${var.prefix}-server-${var.name}"
  description = "IDP node host ${var.name}"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.prefix}-server-${var.name}" }
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.this.id
  description       = "Packages, SSM, S3 artifacts"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "http_cidr" {
  for_each = toset(var.http_ingress_cidrs)

  security_group_id = aws_security_group.this.id
  description       = "HTTP to Nginx"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_ingress_rule" "http_sg" {
  for_each = toset(var.http_ingress_security_group_ids)

  security_group_id            = aws_security_group.this.id
  description                  = "HTTP to Nginx"
  ip_protocol                  = "tcp"
  from_port                    = 80
  to_port                      = 80
  referenced_security_group_id = each.value
}

resource "aws_instance" "this" {
  ami                         = data.aws_ssm_parameter.al2023.insecure_value
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = [aws_security_group.this.id]
  iam_instance_profile        = var.instance_profile
  associate_public_ip_address = var.placement == "public_ip"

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
    Name             = "${var.prefix}-${var.name}"
    "idp:role"       = "node-host"
    "idp:server"     = var.name
    "idp:placement"  = var.placement
    "idp:node-major" = tostring(var.node_major)
  }

  lifecycle {
    # New AMIs must not replace running servers (apps live on them).
    ignore_changes = [ami]
  }

  # Fail fast instead of retrying for the default 10 minutes when AWS has no
  # capacity for this type in this AZ (InsufficientInstanceCapacity).
  timeouts {
    create = "4m"
  }
}

output "instance_id" {
  value = aws_instance.this.id
}

output "private_ip" {
  value = aws_instance.this.private_ip
}

output "public_ip" {
  value = aws_instance.this.public_ip
}

output "availability_zone" {
  value = aws_instance.this.availability_zone
}

output "security_group_id" {
  value = aws_security_group.this.id
}
