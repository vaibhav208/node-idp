# packages/

Shared libraries. Internal packages export TypeScript source; layering is enforced by `pnpm deps:check` (rules in `packages/tooling/dependency-cruiser.cjs`).

Implemented: `tooling`, `config`, `logger`, `db`, `contracts`, `domain`, `events`, `queue`, `telemetry`, `pipeline-catalog`, `pipeline-engine`, `providers/github`, `providers/terraform`.

`orchestrator`, `renderers` and `providers/{aws,nginx,node-pm2}` are empty placeholders: Apply and delete live in `apps/api/src/{apply,deletion}`, and remote work is done by versioned SSM Documents (`scripts/ssm/`), so they are not needed.
