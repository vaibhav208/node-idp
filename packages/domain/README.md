# @idp/domain

Domain model and **port interfaces** that `packages/providers/*` implement. Pure: no Node built-ins, depends only on `@idp/contracts`.

| Port | File | Implemented by |
|---|---|---|
| `IdentityProvider` (sign-in, org membership) | `src/identity.ts` | `@idp/provider-github` (`createGitHubOAuth`) |
| `RepositoryHost` (create repo, commit, OIDC template, environments, variables, secrets, `listRuns`) | `src/repository.ts` | `@idp/provider-github` (`createGitHubRepositories`) |
| `InfrastructureRunner` (apply/destroy a stack, optional `vars`) | `src/infrastructure.ts` | `@idp/provider-terraform` |

Also the `PipelineRun` type. Cloud and server work needs no port: it goes through scripts and SSM Documents.
