import { metrics } from '@opentelemetry/api';
import type { Meter } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import type { IMetricReader } from '@opentelemetry/sdk-metrics';

export type { Meter } from '@opentelemetry/api';

export interface TelemetryOptions {
  /** Becomes the `service.name` resource attribute, e.g. "api" or "worker". */
  readonly serviceName: string;
  /** `IDP_ENV`: local, dev or prod. */
  readonly environment: string;
  /** OTLP/gRPC address of the collector (Telegraf), e.g. http://127.0.0.1:4317. Unset = metrics off. */
  readonly endpoint?: string | undefined;
  /** How often metrics are sent. Default 10 s. */
  readonly exportIntervalMs?: number | undefined;
  /** Tests: use this reader instead of the OTLP exporter. */
  readonly reader?: IMetricReader;
}

export interface Telemetry {
  /** Create instruments with this. A no-op meter when telemetry is off, so callers never branch. */
  readonly meter: Meter;
  readonly enabled: boolean;
  /** Send what has been recorded now. */
  flush(): Promise<void>;
  /** Send the last metrics and stop. Never throws: a down collector must not break shutdown. */
  shutdown(): Promise<void>;
}

const DEFAULT_INTERVAL_MS = 10_000;
/** Give up on a send after this long, so an unreachable collector can't hold up shutdown. */
const EXPORT_TIMEOUT_MS = 3000;

/**
 * Start OpenTelemetry metrics for this process. The provider is kept private
 * (not registered globally), and nothing here throws into the app: if the
 * collector is down, metrics are dropped and the app carries on.
 */
export function startTelemetry(options: TelemetryOptions): Telemetry {
  const interval = options.exportIntervalMs ?? DEFAULT_INTERVAL_MS;
  const reader =
    options.reader ??
    (options.endpoint === undefined
      ? undefined
      : new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter({
            url: options.endpoint,
            timeoutMillis: EXPORT_TIMEOUT_MS,
          }),
          exportIntervalMillis: interval,
          exportTimeoutMillis: Math.min(EXPORT_TIMEOUT_MS, interval),
        }));

  if (!reader) {
    return {
      meter: metrics.getMeter(options.serviceName),
      enabled: false,
      flush: () => Promise.resolve(),
      shutdown: () => Promise.resolve(),
    };
  }

  const provider = new MeterProvider({
    resource: resourceFromAttributes({
      'service.name': options.serviceName,
      'deployment.environment.name': options.environment,
    }),
    readers: [reader],
  });
  const quietly = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch {
      // Metrics are best effort.
    }
  };
  return {
    meter: provider.getMeter(options.serviceName),
    enabled: true,
    flush: () => quietly(() => provider.forceFlush()),
    shutdown: () => quietly(() => provider.shutdown()),
  };
}
