# .github/workflows

- **`ci-platform.yml`**: on pushes to `main` and on pull requests: `pnpm install --frozen-lockfile`, `pnpm check` (format, lint, typecheck, unit tests, dependency rules) and shellcheck. Node from `.node-version`, pnpm from `packageManager` via corepack, read-only token.
- **`node-deploy.yml`**: the reusable deploy workflow that generated app pipelines call. It is released with the pipeline modules as `modules-v*` tags (current `modules-v0.3.0`); your copy of the repo needs that tag (see `STEPS.md`).
