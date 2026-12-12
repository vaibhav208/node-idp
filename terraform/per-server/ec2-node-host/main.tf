# Per-server stack: one IDP node host (M0.4a, D28). A thin wrapper: it finds
# the shared infrastructure from the root stack by tag and passes inputs to
# ../../modules/ec2_node_host. Every server uses this same stack with its own
# <name>.tfvars.json and its own state file stacks/ec2-node-host/<name>.tfstate.
#
# Run through scripts/tf.sh (it sets the backend, credentials and the
# prefix/account/region variables from .env):
#   bash scripts/tf.sh plan  -s ec2-node-host -i web-1 -- -var-file=examples/private-t3-micro.tfvars.json

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74"
    }
  }

  # bucket, key, region and use_lockfile come from scripts/tf.sh (-backend-config).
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
  description = "Server name (tf.sh -i)."
  type        = string
}

# ---------------------------------------------------------------- per server (tfvars.json)
variable "placement" {
  type    = string
  default = "private_alb"
}

variable "instance_type" {
  type    = string
  default = "t3.micro"
}

variable "az_index" {
  description = "Which of the root stack's AZs (0 = first) the server goes in."
  type        = number
  default     = 0
}

variable "node_major" {
  type    = number
  default = 24
}

variable "root_volume_gb" {
  type    = number
  default = 16
}

variable "http_ingress_cidrs" {
  type    = list(string)
  default = []
}

provider "aws" {
  region              = var.region
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      "idp:project"    = var.prefix
      "idp:managed-by" = "terraform"
      "idp:stack"      = "ec2-node-host"
      "idp:server"     = var.name
    }
  }
}

# ---------------------------------------------------------------- shared infrastructure (root stack)
data "aws_vpc" "idp" {
  tags = {
    "idp:project" = var.prefix
    "idp:stack"   = "root"
  }
}

# Same AZ order as the root stack (sorted names).
data "aws_availability_zones" "available" {
  state = "available"
  filter {
    name   = "opt-in-status"
    values = ["opt-in-not-required"]
  }
}

data "aws_subnet" "selected" {
  vpc_id            = data.aws_vpc.idp.id
  availability_zone = sort(data.aws_availability_zones.available.names)[var.az_index]
  tags = {
    "idp:tier" = var.placement == "public_ip" ? "public" : "private"
  }
}

# The shared ALB's security group (absent when ALB_ENABLED=false). Private
# servers accept HTTP only from it (D23).
data "aws_security_groups" "alb" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.idp.id]
  }
  filter {
    name   = "group-name"
    values = ["${var.prefix}-alb"]
  }
}

data "aws_iam_instance_profile" "node_host" {
  name = "${var.prefix}-node-host"
}

module "server" {
  source = "../../modules/ec2_node_host"

  name               = var.name
  prefix             = var.prefix
  vpc_id             = data.aws_vpc.idp.id
  subnet_id          = data.aws_subnet.selected.id
  placement          = var.placement
  instance_type      = var.instance_type
  instance_profile   = data.aws_iam_instance_profile.node_host.name
  node_major         = var.node_major
  root_volume_gb     = var.root_volume_gb
  http_ingress_cidrs = var.http_ingress_cidrs

  http_ingress_security_group_ids = var.placement == "private_alb" ? data.aws_security_groups.alb.ids : []
}

output "instance_id" {
  value = module.server.instance_id
}

output "private_ip" {
  value = module.server.private_ip
}

output "public_ip" {
  value = module.server.public_ip
}

output "availability_zone" {
  value = module.server.availability_zone
}

output "node_major" {
  value = var.node_major
}
