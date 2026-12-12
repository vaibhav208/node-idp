import { startTelemetry } from '@idp/telemetry';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { describe, expect, it } from 'vitest';
import { createWorkerMetrics } from './metrics.ts';

async function collect(use: (m: ReturnType<typeof createWorkerMetrics>) => void) {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
  const telemetry = startTelemetry({ serviceName: 'worker', environment: 'local', reader });
  use(createWorkerMetrics(telemetry.meter));
  await telemetry.flush();
  await telemetry.shutdown();
  return exporter
    .getMetrics()
    .flatMap((batch) => batch.scopeMetrics)
    .flatMap((scope) => scope.metrics);
}

describe('worker metrics', () => {
  it('counts relay results separately and skips zeros', async () => {
    const metrics = await collect((m) => {
      m.relayRound({ published: 2, failed: 0, rejected: 1 });
      m.relayRound({ published: 1, failed: 0, rejected: 0 });
    });
    const points = metrics.find((m) => m.descriptor.name === 'idp.outbox.events')?.dataPoints;
    expect(points?.map((p) => [p.attributes.result, p.value])).toEqual(
      expect.arrayContaining([
        ['published', 3],
        ['rejected', 1],
      ]),
    );
    expect(points).toHaveLength(2);
  });

  it('counts handled events by type and outcome', async () => {
    const metrics = await collect((m) => {
      m.eventHandled('system.ping', 'ok');
      m.eventHandled('system.ping', 'ok');
      m.eventHandled('unknown', 'error');
    });
    const points = metrics.find((m) => m.descriptor.name === 'idp.events.handled')?.dataPoints;
    expect(points?.map((p) => [p.attributes.type, p.attributes.outcome, p.value])).toEqual(
      expect.arrayContaining([
        ['system.ping', 'ok', 2],
        ['unknown', 'error', 1],
      ]),
    );
  });

  it('reports the latest parked and dead-letter counts as gauges', async () => {
    const metrics = await collect((m) => {
      m.attention(1, 5);
      m.attention(2, 7);
    });
    const value = (name: string) =>
      metrics.find((m) => m.descriptor.name === name)?.dataPoints[0]?.value;
    expect(value('idp.outbox.parked')).toBe(2);
    expect(value('idp.queue.dead_letters')).toBe(7);
  });
});
