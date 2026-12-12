# @idp/domain

Domain model and **port interfaces** that `packages/providers/*` implement. Pure: no Node built-ins, depends only on `@idp/contracts`.

| Port | File | Implemented by |
|---|---|---|
| `IdentityProvider` (sign-in, org membership) | `src/identity.ts` | `@idp/provider-github` (`createGitHubOAuth`) |

More ports (repos, cloud, IaC, runtime, proxy) arrive with Phases 2–4.
