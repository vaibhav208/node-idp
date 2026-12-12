# Route http://<alb-dns>/<app>/ to one app on one server (D23, D29): a target
# group with the server's Nginx (port 80) as target, and a listener rule for
# /<app> and /<app>/*. Nginx on the server forwards /<app>/ to the app's port.

variable "app" {
  description = "App name = URL path segment."
  type        = string
  validation {
    # Target group names are limited to 32 characters: "<prefix>-<app>".
    condition     = can(regex("^[a-z][a-z0-9-]{1,18}[a-z0-9]$", var.app))
    error_message = "app: 3-20 characters of a-z, 0-9 and '-', starting with a letter."
  }
}

variable "prefix" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "listener_arn" {
  type = string
}

variable "priority" {
  description = "Listener rule priority, unique per listener (the platform allocates it)."
  type        = number
  validation {
    condition     = var.priority >= 1 && var.priority <= 50000
    error_message = "priority must be 1..50000."
  }
}

variable "instance_id" {
  type = string
}

variable "health_check_path" {
  description = "Defaults to /<app>/ (the app's root through Nginx)."
  type        = string
  default     = null
}

resource "aws_lb_target_group" "this" {
  name                 = "${var.prefix}-${var.app}"
  vpc_id               = var.vpc_id
  target_type          = "instance"
  protocol             = "HTTP"
  port                 = 80
  deregistration_delay = 15

  health_check {
    path                = coalesce(var.health_check_path, "/${var.app}/")
    matcher             = "200-399"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }

  tags = { Name = "${var.prefix}-${var.app}", "idp:app" = var.app }
}

resource "aws_lb_target_group_attachment" "this" {
  target_group_arn = aws_lb_target_group.this.arn
  target_id        = var.instance_id
  port             = 80
}

resource "aws_lb_listener_rule" "this" {
  listener_arn = var.listener_arn
  priority     = var.priority

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this.arn
  }

  condition {
    path_pattern {
      values = ["/${var.app}", "/${var.app}/*"]
    }
  }

  tags = { Name = "${var.prefix}-${var.app}", "idp:app" = var.app }
}

output "target_group_arn" {
  value = aws_lb_target_group.this.arn
}
