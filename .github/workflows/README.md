# .github/workflows

- **`ci-platform.yml`**: on pushes to `main` and on pull requests: `pnpm install --frozen-lockfile`, `pnpm check` (format, lint, typecheck, unit tests, dependency rules) and shellcheck. Node from `.node-version`, pnpm from `packageManager` via corepack, read-only token.
- Later: the reusable `node-deploy.yml`, released as `modules-v*` (M1.8).
