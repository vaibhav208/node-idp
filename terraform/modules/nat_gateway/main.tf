# Managed NAT gateway (NAT_MODE=gateway): simpler and highly available within
# its AZ, but costs about $35+/month in ap-south-1 before data charges.

variable "name" {
  type = string
}

variable "subnet_id" {
  type = string
}

variable "private_route_table_id" {
  type = string
}

variable "internet_route_id" {
  description = "Only used for ordering: the gateway needs the internet gateway."
  type        = string
}

resource "terraform_data" "internet_ready" {
  input = var.internet_route_id
}

resource "aws_eip" "this" {
  domain = "vpc"
  tags   = { Name = "${var.name}-nat" }
}

resource "aws_nat_gateway" "this" {
  allocation_id = aws_eip.this.id
  subnet_id     = var.subnet_id
  tags          = { Name = var.name }

  depends_on = [terraform_data.internet_ready]
}

resource "aws_route" "private_default" {
  route_table_id         = var.private_route_table_id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.this.id
}

output "nat_gateway_id" {
  value = aws_nat_gateway.this.id
}
