# Optional public door to the IDP itself (D36): the shared ALB listens on port 8080
# and forwards everything to the platform host, but only for the CIDRs you list.
# Plain HTTP (no domain or certificate yet): keep the list to your own address.

variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "alb_arn" {
  type = string
}

variable "alb_security_group_id" {
  type = string
}

variable "platform_security_group_id" {
  type = string
}

variable "platform_instance_id" {
  type = string
}

variable "ingress_cidrs" {
  description = "Who may reach the IDP UI on port 8080 of the ALB (PLATFORM_INGRESS_CIDRS)."
  type        = list(string)
}

resource "aws_vpc_security_group_ingress_rule" "alb_in" {
  for_each = toset(var.ingress_cidrs)

  security_group_id = var.alb_security_group_id
  description       = "IDP UI from ${each.value}"
  ip_protocol       = "tcp"
  from_port         = 8080
  to_port           = 8080
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_egress_rule" "alb_out" {
  security_group_id            = var.alb_security_group_id
  description                  = "IDP UI to the platform host"
  ip_protocol                  = "tcp"
  from_port                    = 8080
  to_port                      = 8080
  referenced_security_group_id = var.platform_security_group_id
}

resource "aws_vpc_security_group_ingress_rule" "host_in" {
  security_group_id            = var.platform_security_group_id
  description                  = "IDP UI from the ALB"
  ip_protocol                  = "tcp"
  from_port                    = 8080
  to_port                      = 8080
  referenced_security_group_id = var.alb_security_group_id
}

resource "aws_lb_target_group" "this" {
  name        = "${var.name}-platform"
  port        = 8080
  protocol    = "HTTP"
  target_type = "instance"
  vpc_id      = var.vpc_id

  health_check {
    path                = "/api/healthz"
    matcher             = "200"
    interval            = 15
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }

  tags = { Name = "${var.name}-platform" }
}

resource "aws_lb_target_group_attachment" "this" {
  target_group_arn = aws_lb_target_group.this.arn
  target_id        = var.platform_instance_id
  port             = 8080
}

resource "aws_lb_listener" "this" {
  load_balancer_arn = var.alb_arn
  port              = 8080
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this.arn
  }
}
