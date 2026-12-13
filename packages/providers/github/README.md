# @idp/provider-github

GitHub adapters for the ports in `@idp/domain`.

- `createGitHubOAuth`: sign-in (`IdentityProvider`, M1.5).
- `createGitHubAppAuth` + `createGitHubRepositories`: `RepositoryHost` (Phase 2). Creates a public repo in the app org with an initial commit, replaces the branch content in one commit through the git data API (blobs, one tree without a base, a commit, a non-forced ref update), sets the OIDC subject template (`use_default=false`; `repo`, `context`, `job_workflow_ref`), creates environments, and creates or updates repo variables.
- Authentication is a **GitHub App installation token**: the app's RS256 JWT (private key stays in memory, never logged) is exchanged for a one-hour token that is cached and refreshed a minute early.
- Errors are `RepositoryHostError` with a reason (`already_exists`, `not_found`, `forbidden`, `rate_limited`, `upstream`); messages carry the HTTP status only, never tokens or bodies. Names are validated before any request.

- `listRuns` reads the repo's GitHub Actions runs; secrets are sealed with libsodium to the repo's public key and sent straight to GitHub.

Unit tests use a fake GitHub; every `RepositoryHost` call was also run against real GitHub. Register the App once: see `docs/GITHUB_APP.md`.
