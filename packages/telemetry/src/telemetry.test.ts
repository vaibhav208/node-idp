import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { describe, expect, it } from 'vitest';
import { startTelemetry } from './index.ts';

function memory() {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
  return { exporter, reader };
}

describe('startTelemetry', () => {
  it('is off without an endpoint: instruments work and do nothing', async () => {
    const telemetry = startTelemetry({ serviceName: 'api', environment: 'local' });
    expect(telemetry.enabled).toBe(false);
    telemetry.meter.createCounter('x').add(1);
    await expect(telemetry.flush()).resolves.toBeUndefined();
    await expect(telemetry.shutdown()).resolves.toBeUndefined();
  });

  it('exports instruments with the service name and environment as resource attributes', async () => {
    const { exporter, reader } = memory();
    const telemetry = startTelemetry({ serviceName: 'worker', environment: 'dev', reader });
    expect(telemetry.enabled).toBe(true);

    telemetry.meter.createCounter('idp.test.events', { unit: '{event}' }).add(3, { result: 'ok' });
    await telemetry.flush();

    const [batch] = exporter.getMetrics();
    expect(batch?.resource.attributes).toMatchObject({
      'service.name': 'worker',
      'deployment.environment.name': 'dev',
    });
    const metric = batch?.scopeMetrics[0]?.metrics.find(
      (m) => m.descriptor.name === 'idp.test.events',
    );
    expect(metric?.dataPoints[0]).toMatchObject({ value: 3, attributes: { result: 'ok' } });
    await telemetry.shutdown();
  });

  it('never throws when the collector is unreachable, and shutdown is quick', async () => {
    // Nothing listens on this port.
    const telemetry = startTelemetry({
      serviceName: 'api',
      environment: 'local',
      endpoint: 'http://127.0.0.1:1',
      exportIntervalMs: 1000,
    });
    telemetry.meter.createCounter('idp.test.dropped').add(1);

    const started = performance.now();
    await expect(telemetry.flush()).resolves.toBeUndefined();
    await expect(telemetry.shutdown()).resolves.toBeUndefined();
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
