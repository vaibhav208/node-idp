# @idp/tooling

Shared build-time config. Depends on no other `@idp` package, and runtime `src/` code must never import it (`tooling-not-at-runtime`).

| Export | Use |
|---|---|
| `@idp/tooling/tsconfig/node.json` | Packages that run on Node: `{ "extends": "@idp/tooling/tsconfig/node.json", "include": ["src"] }` |
| `@idp/tooling/tsconfig/pure.json` | Pure packages (`contracts`, `domain`, `renderers`, `pipeline-engine`): no Node types |
| `@idp/tooling/eslint` | `idpConfig(import.meta.dirname)` in each package's `eslint.config.js` (type-aware typescript-eslint strict + stylistic, `consistent-type-imports`, no `console`) |
| `@idp/tooling/prettier` | Prettier options (referenced from the root `package.json`) |
| `dependency-cruiser.cjs` | Package layering and import rules for `pnpm deps:check`. Edit `ALLOW` to change a layer. |

TypeScript settings: strict, `noUncheckedIndexedAccess`, `erasableSyntaxOnly` (no `enum`, namespaces or parameter properties), `verbatimModuleSyntax`, relative imports with `.ts` extensions, no emit (Node strips types at runtime).
