# terraform/

The **root stack**: shared AWS infrastructure for the IDP (M0.3). One `terraform apply` here creates all of it, and `bash scripts/teardown.sh` deletes all of it again. For the full cycle use `bash scripts/idp-up.sh` and `bash scripts/idp-down.sh` (they also handle the platform host, servers and parameters).

Configuration comes from the repo's `../.env` (parsed in `config.tf`); there is no tfvars file. `terraform_data.config_check` validates every value during `plan` and names the key, never its value. Secrets stay sensitive and never appear in plans or outputs. Root state is **local** (`terraform.tfstate`, git-ignored) because this stack creates the state bucket for every other stack.

## Use (from the repo root)

```bash
cd terraform
terraform init                 # once; downloads the AWS provider pinned in .terraform.lock.hcl
terraform plan                 # read-only: shows what would be created
terraform apply                # creates it (asks for "yes")
cd .. && bash scripts/verify-platform.sh

bash scripts/teardown.sh --plan    # what would be deleted
bash scripts/teardown.sh           # delete everything, then check for leftovers
bash scripts/teardown.sh --check   # only check for leftovers
```

## What it creates

| Module | Resources | Cost (ap-south-1) |
|---|---|---|
| `state_backend` (`modules/s3_bucket`) | `<prefix>-tfstate-<account>-<region>`: versioned, SSE-S3, private, TLS only | cents |
| `artifacts` (`modules/s3_bucket`) | `<prefix>-artifacts-<account>-<region>`: same, objects expire after `ARTIFACT_RETENTION_DAYS` | cents |
| `backups` (`modules/s3_bucket`) | `<prefix>-backups-<account>-<region>`: backups of deleted apps (code + configuration), objects expire after `BACKUP_RETENTION_DAYS` (default 10) | cents |
| `network` | VPC, public + private subnet per AZ (`AZ_COUNT`), internet gateway, route tables, S3 gateway endpoint, default SG with no rules | free |
| `nat_instance` (`NAT_MODE=instance`) | `t4g.micro` Amazon Linux 2023 with iptables NAT, public IP (no Elastic IP), SSM access, `cpu_credits = standard` | about $3/month + $3.6/month for the public IPv4 |
| `nat_gateway` (`NAT_MODE=gateway`) | Elastic IP + managed NAT gateway | about $35+/month |
| `node_host` | Role + instance profile `<prefix>-node-host` (SSM core, read artifacts) | free |
| `platform_iam` | Role `<prefix>-operator` (only `<PREFIX>-*` documents, only `idp:role=node-host` instances, no shell sessions); policy `<prefix>-apps-boundary` | free |
| `github_oidc` | IAM OIDC provider for `token.actions.githubusercontent.com` (one per account) | free |
| `alb` (`ALB_ENABLED`) | Shared application load balancer, path-based routing to app servers; optional `:8080` listener for the platform UI (`platform_route`, restricted to `PLATFORM_INGRESS_CIDRS`) | about $20-25/month |
| `platform_host` (`PLATFORM_HOST_ENABLED`) | `t3.small` in a private subnet, no inbound, role `idp-platform` (SSM core, PowerUserAccess, IAM under `/idp/`, assume the operator role) | about $15/month |
| `ssm_documents` | `IDP-Inspect`, `IDP-BootstrapHost`, `IDP-DeployRelease`, `IDP-Rollback`, `IDP-AppLogs`, `IDP-RemoveApp`, `IDP-PlatformSetup` (from `scripts/ssm/*.sh`) | free |
| Parameter Store | `/<prefix>/platform/{env,github-app,root-outputs}` (written by `scripts/platform-config.sh` and Terraform), app runtime settings under `/<prefix>/apps/` | free |
| budget | `<prefix>-monthly`: `BUDGET_MONTHLY_USD`, emails `BUDGET_ALERT_EMAIL` at 80% actual / 100% forecast | free |

All resources carry the tags `idp:project=<prefix>`, `idp:managed-by=terraform` and `idp:stack=root`; that tag is how `teardown.sh` finds leftovers. Set `NAT_MODE=none` to skip NAT entirely while no servers exist (cheapest).

## Deleting (D27)

- `scripts/teardown.sh` refuses while per-server stacks still have state under `stacks/` in the state bucket (their servers would be orphaned), asks you to type the account ID, runs `terraform destroy`, then lists anything still tagged `idp:project=<prefix>` and any IAM role under `/idp/`.
- With `FORCE_DESTROY_BUCKETS=true` (default) the buckets are deleted with their contents. Set it to `false` and `apply` once to protect them.
- After a teardown, `terraform apply` recreates everything empty.

## Notes

- Never use module-level `depends_on`; ordering goes through a `terraform_data` carrier (see `nat_instance`, `internet_ready`).
- The NAT instance ignores AMI updates. Replace it deliberately with `terraform apply -replace='module.nat_instance[0].aws_instance.this'`.
- `terraform plan -var env_file=/path/to/other.env` plans against another `.env` (used for testing).

- `PLATFORM_*` keys in `.env` control the hosted platform (`PLATFORM_HOST_ENABLED`, `PLATFORM_INSTANCE_TYPE`, `PLATFORM_INGRESS_CIDRS`; `auto` = this machine's public /32). The root also writes `.outputs.json` (git-ignored), which scripts use when Terraform state is not available.
