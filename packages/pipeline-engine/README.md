# @idp/pipeline-engine

Pure resolver and generator: ordered modules → GitHub Actions workflow YAML.

`resolvePipeline(catalog, chosen)` checks the user's choice (known modules, no duplicates, `requires`, valid params, a package module) and orders it by stage; `generateWorkflow(...)` renders the app workflow: one build job of module steps, then one call to `node-deploy.yml` per environment, each waiting for the one before. Pure, deterministic, malformed input refused without echoing it. The real-catalogue and actionlint test lives in `apps/api` (`pipeline.test.ts`).
