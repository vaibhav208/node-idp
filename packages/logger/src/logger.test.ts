import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { getLogContext, withLogContext } from './context.ts';
import { createLogger } from './logger.ts';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    name: 'test',
    level: 'debug',
    destination: {
      write: (line: string) => {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  });
  return { logger, lines };
}

describe('createLogger', () => {
  it('writes JSON with service, string level and ISO time', () => {
    const { logger, lines } = capture();
    logger.info({ app: 'demo' }, 'hello');

    expect(lines[0]).toMatchObject({ service: 'test', level: 'info', app: 'demo', msg: 'hello' });
    expect(String(lines[0]?.time)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('redacts secrets at the top level, one level down and in request headers', () => {
    const { logger, lines } = capture();
    logger.info(
      {
        password: 'p1',
        user: { name: 'a', password: 'p2', token: 't1' },
        env: { AWS_SECRET_ACCESS_KEY: 'k1', POSTGRES_PASSWORD: 'p3' },
        req: { headers: { authorization: 'Bearer x', cookie: 'sid=y', accept: 'json' } },
      },
      'login',
    );

    const line = JSON.stringify(lines[0]);
    for (const secret of ['p1', 'p2', 't1', 'k1', 'p3', 'Bearer x', 'sid=y']) {
      expect(line).not.toContain(secret);
    }
    expect(lines[0]).toMatchObject({
      user: { name: 'a', password: '[redacted]' },
      req: { headers: { accept: 'json', authorization: '[redacted]' } },
    });
  });
});

describe('withLogContext', () => {
  it('adds context fields to log lines and merges nested contexts', () => {
    const { logger, lines } = capture();
    withLogContext({ requestId: 'r1' }, () => {
      withLogContext({ correlationId: 'c1' }, () => {
        logger.info('inner');
      });
      logger.info('outer');
    });
    logger.info('none');

    expect(lines[0]).toMatchObject({ requestId: 'r1', correlationId: 'c1' });
    expect(lines[1]).toMatchObject({ requestId: 'r1' });
    expect(lines[1]).not.toHaveProperty('correlationId');
    expect(lines[2]).not.toHaveProperty('requestId');
  });

  it('does not repeat a key that a child logger already binds', () => {
    const lines: string[] = [];
    const logger = createLogger({
      name: 'test',
      destination: { write: (l: string) => lines.push(l) },
    });
    withLogContext({ requestId: 'r1', userId: 'u1' }, () => {
      logger.child({ requestId: 'r1' }).info('child');
    });

    expect(lines[0]?.match(/"requestId"/g)).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ requestId: 'r1', userId: 'u1' });
  });

  it('keeps concurrent async contexts apart', async () => {
    const seen = await Promise.all(
      ['a', 'b'].map((id) =>
        withLogContext({ requestId: id }, async () => {
          await sleep(id === 'a' ? 10 : 1);
          return getLogContext().requestId;
        }),
      ),
    );

    expect(seen).toEqual(['a', 'b']);
    expect(getLogContext()).toEqual({});
  });
});
