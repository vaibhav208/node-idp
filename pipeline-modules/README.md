# pipeline-modules/

Drag-and-drop CI/CD building blocks. Each module is `<id>/{action.yml, module.yaml}`; released with the reusable deploy workflow as `modules-v*`.

**Status:** starter modules `setup-node`, `install-deps`, `lint`, `test`, `build`, `upload-artifact` (M1.8). Each folder has `module.yaml` (schema: `packages/pipeline-catalog`) and a composite `action.yml`: third-party actions pinned to a commit SHA, inputs only through `env`. The deploy step is not a module: it is the reusable `.github/workflows/node-deploy.yml`.
