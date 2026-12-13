# One shared Application Load Balancer in the public subnets (D2, D23).
# Apps are reached by path: http://<alb-dns>/<app>/. Each app adds its own
# target group and listener rule through the per-app stack app-route; the
# default action answers 404 for paths no app owns.

variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "vpc_cidr" {
  type = string
}

variable "public_subnet_ids" {
  type = list(string)
}

variable "ingress_cidrs" {
  description = "Who may reach the ALB on port 80 (INGRESS_CIDRS, D23)."
  type        = list(string)
}

resource "aws_security_group" "this" {
  name        = "${var.name}-alb"
  description = "Shared IDP ALB: HTTP in from INGRESS_CIDRS, HTTP out to servers in the VPC"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.name}-alb" }
}

resource "aws_vpc_security_group_ingress_rule" "http" {
  for_each = toset(var.ingress_cidrs)

  security_group_id = aws_security_group.this.id
  description       = "HTTP from ${each.value}"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_egress_rule" "to_servers" {
  security_group_id = aws_security_group.this.id
  description       = "HTTP to Nginx on servers"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = var.vpc_cidr
}

resource "aws_lb" "this" {
  name               = "${var.name}-alb"
  load_balancer_type = "application"
  internal           = false
  subnets            = var.public_subnet_ids
  security_groups    = [aws_security_group.this.id]

  drop_invalid_header_fields = true
  idle_timeout               = 60
  # Must stay deletable by scripts/teardown.sh (D27).
  enable_deletion_protection = false

  tags = { Name = "${var.name}-alb" }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
      message_body = "No IDP app at this path.\n"
    }
  }
}

output "arn" {
  value = aws_lb.this.arn
}

output "dns_name" {
  value = aws_lb.this.dns_name
}

output "listener_arn" {
  value = aws_lb_listener.http.arn
}

output "security_group_id" {
  value = aws_security_group.this.id
}
