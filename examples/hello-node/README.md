# examples/hello-node

The smallest app for testing deploys (M0.4b): no dependencies, answers every request with JSON naming its release. Not part of the pnpm workspace.

```bash
# repo root: package, upload and deploy (the platform's CI does this later, D18)
sha=$(bash scripts/artifact-upload.sh -a hello -e dev -d examples/hello-node)
bash scripts/ssm-run.sh -s web-1 -d DeployRelease -p AppName=hello -p Env=dev -p Sha=$sha -p Port=3001 -p MemoryMb=128
curl http://<alb-dns>/hello/
```

## The workflow is generated

`.github/workflows/deploy.yml` is rendered by `@idp/pipeline-engine` from the modules in `pipeline-modules/`; a test in `apps/api/src/pipeline.test.ts` fails if it drifts. To regenerate after an intended change, render the same module list with `generateWorkflow` (see that test) and copy the output over the file.
