# packages/providers/

Adapters that implement the interfaces in `@idp/domain`. A provider never imports another provider.

- `github`: identity (OAuth) and repository host (GitHub App): repos, commits, variables, secrets, runs.
- `terraform`: runs `scripts/tf.sh` for per-server and per-app stacks.
- `aws`, `nginx`, `node-pm2`: empty placeholders; AWS and server work is done through scripts and SSM Documents.
