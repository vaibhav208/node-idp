import type { Meter } from '@idp/telemetry';
import type { RelayResult } from './relay.ts';

/** What the worker reports. Names use the `idp.` prefix; attribute values are fixed words, never IDs or payloads. */
export interface WorkerMetrics {
  /** One relay round: counts per result. */
  relayRound(result: RelayResult): void;
  /** One event handled (or failed) by the queue consumer. */
  eventHandled(type: string, outcome: 'ok' | 'error'): void;
  /** Latest counts from the once-a-minute attention check. */
  attention(parked: number, deadLettered: number): void;
}

export function createWorkerMetrics(meter: Meter): WorkerMetrics {
  const outbox = meter.createCounter('idp.outbox.events', {
    unit: '{event}',
    description: 'Outbox events by relay result (published, failed, rejected)',
  });
  const handled = meter.createCounter('idp.events.handled', {
    unit: '{event}',
    description: 'Domain events processed by the queue consumer',
  });
  let parked = 0;
  let dead = 0;
  meter
    .createObservableGauge('idp.outbox.parked', {
      unit: '{event}',
      description: 'Outbox events the relay gave up on',
    })
    .addCallback((result) => {
      result.observe(parked);
    });
  meter
    .createObservableGauge('idp.queue.dead_letters', {
      unit: '{job}',
      description: 'Jobs in the dead-letter queue',
    })
    .addCallback((result) => {
      result.observe(dead);
    });

  return {
    relayRound(result) {
      if (result.published > 0) outbox.add(result.published, { result: 'published' });
      if (result.failed > 0) outbox.add(result.failed, { result: 'failed' });
      if (result.rejected > 0) outbox.add(result.rejected, { result: 'rejected' });
    },
    eventHandled(type, outcome) {
      handled.add(1, { type, outcome });
    },
    attention(parkedNow, deadNow) {
      parked = parkedNow;
      dead = deadNow;
    },
  };
}
