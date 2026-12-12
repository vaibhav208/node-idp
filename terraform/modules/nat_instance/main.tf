# Cheap NAT for the private subnets (NAT_MODE=instance, the default, D21):
# one small Amazon Linux 2023 instance in a public subnet with iptables
# masquerading. It gets a public IP at launch (no Elastic IP, D2), so a stop
# and start changes its address; nothing depends on that address.

variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "vpc_cidr" {
  type = string
}

variable "subnet_id" {
  type = string
}

variable "private_route_table_id" {
  type = string
}

variable "instance_type" {
  type = string
}

variable "internet_route_id" {
  description = "Only used for ordering: the instance needs internet access at boot."
  type        = string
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

# Carries the dependency on the internet route (no module-level depends_on).
resource "terraform_data" "internet_ready" {
  input = var.internet_route_id
}

resource "aws_security_group" "this" {
  name        = "${var.name}-nat"
  description = "NAT instance: traffic from the VPC in, anything out"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.name}-nat" }
}

resource "aws_vpc_security_group_ingress_rule" "from_vpc" {
  security_group_id = aws_security_group.this.id
  description       = "Everything from inside the VPC (to be forwarded)"
  ip_protocol       = "-1"
  cidr_ipv4         = var.vpc_cidr
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.this.id
  description       = "Forwarded and own traffic to the internet"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

# SSM access only, for troubleshooting with Session Manager. No SSH key.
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
  name               = "${var.name}-nat-instance"
  path               = "/idp/"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "this" {
  name = "${var.name}-nat-instance"
  path = "/idp/"
  role = aws_iam_role.this.name
}

resource "aws_instance" "this" {
  ami                         = data.aws_ssm_parameter.al2023.insecure_value
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = [aws_security_group.this.id]
  iam_instance_profile        = aws_iam_instance_profile.this.name
  associate_public_ip_address = true
  source_dest_check           = false

  user_data = templatefile("${path.module}/user-data.sh.tftpl", { vpc_cidr = var.vpc_cidr })
  # A changed boot script only runs on a new instance.
  user_data_replace_on_change = true

  # Burstable instances default to "unlimited" on t4g/t3, which can bill extra
  # CPU credits. NAT needs very little CPU.
  credit_specification {
    cpu_credits = "standard"
  }

  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = 8
    encrypted   = true
  }

  tags = { Name = "${var.name}-nat", "idp:role" = "nat" }

  lifecycle {
    # New AL2023 AMIs appear often; don't replace a working NAT for each one.
    # Recreate deliberately with: terraform apply -replace='module.nat_instance[0].aws_instance.this'
    ignore_changes = [ami]
  }

  depends_on = [terraform_data.internet_ready]
}

resource "aws_route" "private_default" {
  route_table_id         = var.private_route_table_id
  destination_cidr_block = "0.0.0.0/0"
  network_interface_id   = aws_instance.this.primary_network_interface_id
}

output "instance_id" {
  value = aws_instance.this.id
}
