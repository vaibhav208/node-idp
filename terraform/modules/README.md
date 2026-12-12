# terraform/modules

Modules used by the root stack (`terraform/main.tf`):

- `s3_bucket`: private, versioned, encrypted, TLS-only bucket (used twice: `state_backend` and `artifacts`).
- `network`, `nat_instance`, `nat_gateway`: VPC and egress (D21).
- `node_host`, `platform_iam`, `github_oidc`: IAM (D15, D22).
- `ssm_documents`: SSM Command documents built from `scripts/ssm/*.sh`.

Each module is a single `main.tf` (variables, resources, outputs). See `terraform/README.md`.
