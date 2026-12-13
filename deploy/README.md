# deploy/

`compose/` holds the Docker Compose file: Postgres by default, plus the `observability` profile (Grafana, Loki, Alloy, Telegraf, InfluxDB). On the hosted platform (`scripts/idp-up.sh`) the API, worker and UI run as systemd services and Nginx next to this Compose stack. See [`STEPS.md`](../STEPS.md).
