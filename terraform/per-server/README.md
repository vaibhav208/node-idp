# terraform/per-server

Per-server and per-app stacks (D28). Each stack is a **thin wrapper**: it finds the shared infrastructure from the root stack by tag and passes inputs to a reusable module in `terraform/modules/`. Every server (or app) uses the same stack code with:

- its own inputs: `<stack>/instances/<name>.tfvars.json` (git-ignored; the platform generates these, `examples/` shows the shape);
- its own state: `s3://<state bucket>/stacks/<stack>/<name>.tfstate` with S3 native locking;
- its own working dir: `<stack>/.terraform-instances/<name>` (git-ignored).

Run them through `scripts/tf.sh` (later the platform's tf-runner does the same):

```bash
# repo root
bash scripts/tf.sh plan    -s ec2-node-host -i web-1 -- -out=web-1.tfplan
bash scripts/tf.sh apply   -s ec2-node-host -i web-1 -- web-1.tfplan
bash scripts/tf.sh output  -s ec2-node-host -i web-1
bash scripts/tf.sh destroy -s ec2-node-host -i web-1
```

| Stack | Module | Creates | Milestone |
|---|---|---|---|
| `ec2-node-host` | `ec2_node_host` | One node host: AL2023 instance (IMDSv2, encrypted gp3, standard CPU credits, no SSH key), its security group (no inbound ports unless given), tags `idp:role=node-host`, `idp:server`, `idp:placement`, `idp:node-major`. Placement `private_alb` (private subnet) or `public_ip` (public subnet, no Elastic IP), D2. | M0.4a |
| `app-route` | `alb_app_route` | Per app: target group (the server's Nginx, port 80, health check `/<app>/`) and ALB listener rule `/<app>`, `/<app>/*` (D23). Inputs `{ "server": "web-1", "priority": 100 }`; the instance name is the app name. | M0.4b |
| `app-deploy-access` | `app_deploy_role` | Per app environment: IAM role `<prefix>-deploy-<app>-<env>` under `/idp/apps/` with the `<prefix>-apps-boundary`, trusting only `node-deploy.yml@refs/tags/modules-v*` for that repo (immutable org/repo IDs) and GitHub environment (D15, D19). May upload to `s3://<artifacts>/<app>/<env>/` and run `<PREFIX>-DeployRelease` on its own server. Instance name `<app>-<env>`; inputs `app, environment, server, github_repo, github_repo_id, github_org_id` (`examples/app-env.tfvars.json`). | M0.4c |

After creating a server, install its software with the SSM Document (D29: one Node major per server):

```bash
bash scripts/ssm-run.sh -s web-1 -d BootstrapHost -p NodeMajor=24
bash scripts/ssm-run.sh -s web-1 -d Inspect
```

`scripts/teardown.sh` refuses to delete the root stack while any stack here still has state: destroy servers first.
