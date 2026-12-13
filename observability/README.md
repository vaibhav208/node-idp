# observability/

Config for the `observability` Compose profile (D11, D12). Local only, free, everything bound to 127.0.0.1.

```bash
pnpm obs:init     # generates GRAFANA_ADMIN_PASSWORD and the InfluxDB admin token (never printed)
pnpm obs:up       # Grafana, Loki, Alloy, Telegraf, InfluxDB 3 Core (pulls ~1 GB the first time)
pnpm obs:ps | obs:logs | obs:down      # `obs:down` keeps the data volumes
```

| Service | Address | Role |
|---|---|---|
| Grafana 13 | http://127.0.0.1:3001/grafana/ (user `admin`, password = `GRAFANA_ADMIN_PASSWORD` in `.env`) | dashboards; datasources `Loki` and `InfluxDB` provisioned from `grafana/provisioning` |
| Loki 3.7 | 127.0.0.1:3100 | logs, kept 7 days (`loki/loki.yaml`) |
| Alloy v1.22 | 127.0.0.1:12345 (UI) | tails `.logs/*.log` and ships to Loki (`alloy/config.alloy`); labels `service` and `level` only |
| Telegraf 1.40 | 127.0.0.1:4317 (OTLP/gRPC) | receives OpenTelemetry metrics, writes to InfluxDB (`telegraf/telegraf.conf`) |
| InfluxDB 3.12 Core | 127.0.0.1:8181 | metrics; Core keeps about 72 h queryable by design, long-range history lives in Postgres |

- **Logs:** apps write one JSON object per line (pino, secrets redacted before writing) to `.logs/<service>.log`; Alloy parses `level`, `service` and `time`.
- **Metrics:** set `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4317` in `.env`; the API and worker then send OpenTelemetry metrics through Telegraf (list in `packages/telemetry/README.md`). `LOG_DIR=.logs` turns on the log files.
- **Dashboard:** `IDP overview` (Grafana → Dashboards → IDP) is provisioned from `grafana/provisioning/dashboards/idp-overview.json`. Edit the JSON and run `pnpm obs:down && pnpm obs:up` (the UI copy is read-only). Metric panels show cumulative counts since the process started.
- **Auth:** InfluxDB runs with auth on (only `/health` is open). Its token lives in `.env` and in `observability/.secrets/influxdb-admin-token.json` (git-ignored, mounted read-only into the container). Telegraf and Grafana read it from the environment.
- **Reset:** `docker compose -f deploy/compose/compose.yaml --env-file .env --profile observability down -v` also deletes the data volumes.
- On Linux (the hosted platform) the token file is mode 0644 inside a 0700 folder so the container user can read it. Grafana is served under `/grafana/` (`GF_SERVER_SERVE_FROM_SUB_PATH`; `GRAFANA_ROOT_URL`). On the host, Nginx proxies `<address>/grafana/` to it through the same ALB door as the UI; locally open http://127.0.0.1:3001/grafana/. Without the ALB door use `bash scripts/idp-open.sh --grafana`.
