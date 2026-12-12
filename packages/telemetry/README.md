# @idp/telemetry

OpenTelemetry metrics for the platform's processes. `startTelemetry({ serviceName, environment, endpoint })` returns a `meter`, plus `flush()` and `shutdown()`.

- **Off by default:** without `OTEL_EXPORTER_OTLP_ENDPOINT` the meter is a no-op, so code never branches on it.
- **Best effort:** an unreachable collector drops metrics; it never throws into the app, and shutdown gives up after 3 s.
- **On:** set `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4317` (Telegraf, `pnpm obs:up`). `OTEL_METRIC_EXPORT_INTERVAL_MS` defaults to 10000.
- Apps import only this package (it re-exports the `Meter` type). Attribute values must be fixed words (route patterns, event types), never IDs or user input.

Metrics today (InfluxDB measurement = metric name; counters have the field `counter`, gauges `gauge`, histograms `count`, `sum`, `min`, `max` and one field per bucket; tags `service.name`, `deployment.environment.name` plus the attributes):

| Metric | Service | Attributes |
|---|---|---|
| `http.server.request.duration` (histogram, s) | api | `http.request.method`, `http.route` (pattern, `unmatched` for 404), `http.response.status_code` |
| `idp.outbox.events` (counter) | worker | `result` = published, failed, rejected |
| `idp.events.handled` (counter) | worker | `type` (catalogue types, else `unknown`), `outcome` = ok, error |
| `idp.outbox.parked`, `idp.queue.dead_letters` (gauges) | worker | refreshed once a minute |
