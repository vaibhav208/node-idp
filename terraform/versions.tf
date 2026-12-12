terraform {
  # >= 1.10 for S3 native state locking (use_lockfile) in the per-server stacks.
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74"
    }
  }

  # Root state stays local (terraform/terraform.tfstate, git-ignored):
  # this root creates the S3 bucket that holds every other stack's state.
}

provider "aws" {
  region = local.region

  # keys: IAM-user access keys from .env (explicit values beat any exported
  # AWS_* variables). profile: the named profile from .env.
  access_key = local.use_keys ? local.cfg.AWS_ACCESS_KEY_ID : null
  secret_key = local.use_keys ? local.aws_secret_access_key : null
  profile    = local.use_keys ? null : local.cfg.AWS_PROFILE

  # Refuse to touch any account except the one named in .env.
  allowed_account_ids = [local.account_id]

  default_tags {
    tags = local.common_tags
  }
}
