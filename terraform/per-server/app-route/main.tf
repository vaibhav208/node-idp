# Per-app stack: route http://<alb-dns>/<app>/ to the app's server (M0.4b,
# D23, D28). A thin wrapper around ../../modules/alb_app_route; the instance
# name (tf.sh -i) is the app name. Inputs in instances/<app>.tfvars.json:
#   { "server": "web-1", "priority": 100 }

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
  description = "App name (tf.sh -i) = URL path segment."
  type        = string
}

# ---------------------------------------------------------------- per app (tfvars.json)
variable "server" {
  description = "Name of the server (idp:server tag) that runs the app."
  type        = string
}

variable "priority" {
  type = number
}

variable "health_check_path" {
  type    = string
  default = null
}

provider "aws" {
  region              = var.region
  allowed_account_ids = [var.account_id]

  default_tags {
    tags = {
      "idp:project"    = var.prefix
      "idp:managed-by" = "terraform"
      "idp:stack"      = "app-route"
      "idp:app"        = var.name
      "idp:server"     = var.server
    }
  }
}

# ---------------------------------------------------------------- shared infrastructure
data "aws_vpc" "idp" {
  tags = {
    "idp:project" = var.prefix
    "idp:stack"   = "root"
  }
}

data "aws_lb" "shared" {
  name = "${var.prefix}-alb"
}

data "aws_lb_listener" "http" {
  load_balancer_arn = data.aws_lb.shared.arn
  port              = 80
}

data "aws_instance" "server" {
  filter {
    name   = "tag:idp:server"
    values = [var.server]
  }
  filter {
    name   = "tag:idp:role"
    values = ["node-host"]
  }
  filter {
    name   = "instance-state-name"
    values = ["running"]
  }
}

module "route" {
  source = "../../modules/alb_app_route"

  app               = var.name
  prefix            = var.prefix
  vpc_id            = data.aws_vpc.idp.id
  listener_arn      = data.aws_lb_listener.http.arn
  priority          = var.priority
  instance_id       = data.aws_instance.server.id
  health_check_path = var.health_check_path
}

output "url" {
  value = "http://${data.aws_lb.shared.dns_name}/${var.name}/"
}
