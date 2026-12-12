import { describe, expect, it } from 'vitest';
import { checkEnvelope, EVENT_CATALOGUE, EVENT_TYPE, isEventType, newEvent } from './index.ts';

const ID = '01937a4e-1234-7000-8000-000000000001';
const envelope = (over: Record<string, unknown> = {}) => ({
  id: ID,
  type: 'system.ping',
  aggregateType: 'system',
  aggregateId: ID,
  actorId: null,
  correlationId: null,
  occurredAt: '2026-12-13T08:00:00.000Z',
  payload: { message: 'hello' },
  ...over,
});

describe('catalogue', () => {
  it('names every event in dotted lowercase', () => {
    for (const type of Object.keys(EVENT_CATALOGUE)) expect(type).toMatch(EVENT_TYPE);
  });

  it.each(['Created', 'created', 'app..created', 'app.Created', '1app.created'])(
    'rejects the event name %j',
    (name) => {
      expect(EVENT_TYPE.test(name)).toBe(false);
    },
  );

  it('knows its own types only', () => {
    expect(isEventType('system.ping')).toBe(true);
    expect(isEventType('system.unknown')).toBe(false);
    expect(isEventType('toString')).toBe(false); // not a prototype lookup
  });
});

describe('newEvent', () => {
  it('shapes a validated outbox row', () => {
    expect(
      newEvent('system.ping', {
        aggregateType: 'system',
        aggregateId: ID,
        payload: { message: 'hi' },
      }),
    ).toEqual({
      aggregateType: 'system',
      aggregateId: ID,
      eventType: 'system.ping',
      payload: { message: 'hi' },
      actorId: null,
      correlationId: null,
    });
  });

  it('refuses a payload that does not match, and extra fields', () => {
    const make = (payload: object) =>
      newEvent('system.ping', {
        aggregateType: 'system',
        aggregateId: ID,
        payload: payload as { message: string },
      });
    expect(() => make({})).toThrow();
    expect(() => make({ message: '' })).toThrow();
    expect(() => make({ message: 'x', extra: 1 })).toThrow();
  });

  it('refuses an aggregate ID that is not a UUID', () => {
    expect(() =>
      newEvent('system.ping', {
        aggregateType: 'system',
        aggregateId: 'nope',
        payload: { message: 'x' },
      }),
    ).toThrow();
  });
});

describe('checkEnvelope', () => {
  it('accepts a known event and says whether it is audited', () => {
    expect(checkEnvelope(envelope())).toEqual({ ok: true, type: 'system.ping', audit: true });
  });

  it.each([
    [envelope({ type: 'system.unknown' }), 'unknown_type'],
    [envelope({ payload: { message: 1 } }), 'invalid_payload'],
    [envelope({ aggregateId: 'nope' }), 'invalid_envelope'],
    [envelope({ type: 'Bad Type' }), 'invalid_envelope'],
    [null, 'invalid_envelope'],
  ])('refuses %#: %s', (raw, reason) => {
    expect(checkEnvelope(raw)).toEqual({ ok: false, reason });
  });

  it('never puts payload values in the reason', () => {
    const result = checkEnvelope(envelope({ payload: { message: 12345, token: 'secret-value' } }));
    expect(JSON.stringify(result)).not.toContain('secret-value');
  });
});
