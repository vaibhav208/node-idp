# deploy/compose

Docker Compose for the platform. Currently only **Postgres 18** (`postgres:18-alpine`); api, web, worker and tf-runner are added as they are built, and the `observability` profile in M1.7.

Run from the repo root through pnpm, which passes `--env-file .env`:

```bash
pnpm db:up      # start Postgres and wait until healthy
pnpm db:psql    # psql inside the container
pnpm db:down    # stop (the data volume idp_pgdata is kept)
```

- Postgres listens on **127.0.0.1** only (`POSTGRES_PORT`, default 5432), never on the network.
- `POSTGRES_PASSWORD` must be set first: `bash scripts/init-secrets.sh`.
- To wipe local data: `docker compose -f deploy/compose/compose.yaml --env-file .env down -v`.
