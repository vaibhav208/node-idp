import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './load-config.ts';
import { appEnv, databaseEnv, isDatabaseKey } from './schemas.ts';

const db = {
  POSTGRES_DB: 'idp',
  POSTGRES_USER: 'idp',
  POSTGRES_PASSWORD: 'super-secret-value',
};

function captureError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('loadConfig', () => {
  it('parses sections, applies defaults and coerces numbers', () => {
    const config = loadConfig({ app: appEnv, db: databaseEnv }, { ...db, POSTGRES_PORT: '6543' });

    expect(config.app).toEqual({ IDP_ENV: 'local', LOG_LEVEL: 'info', IDP_NAME_PREFIX: 'idp' });
    expect(config.db.POSTGRES_PORT).toBe(6543);
    expect(config.db.POSTGRES_HOST).toBe('127.0.0.1');
  });

  it('keeps only the keys a section declares', () => {
    const config = loadConfig({ db: databaseEnv }, { ...db, AWS_SECRET_ACCESS_KEY: 'x' });

    expect(Object.keys(config.db).sort()).toEqual(
      [
        'POSTGRES_DB',
        'POSTGRES_HOST',
        'POSTGRES_PASSWORD',
        'POSTGRES_PORT',
        'POSTGRES_USER',
      ].sort(),
    );
  });

  it('treats empty and whitespace-only values as unset', () => {
    const error = captureError(() =>
      loadConfig({ db: databaseEnv }, { ...db, POSTGRES_PASSWORD: '   ' }),
    );

    expect(error.problems).toEqual(['POSTGRES_PASSWORD: is required']);
  });

  it('lists every problem across sections and never includes values', () => {
    const error = captureError(() =>
      loadConfig(
        { app: appEnv, db: databaseEnv },
        {
          LOG_LEVEL: 'loud-secret-level',
          IDP_NAME_PREFIX: 'BAD_PREFIX_secret',
          POSTGRES_PORT: 'not-a-port-secret',
          POSTGRES_PASSWORD: 'super-secret-value',
        },
      ),
    );

    expect(error.problems).toEqual([
      'LOG_LEVEL: must be one of trace, debug, info, warn, error',
      'IDP_NAME_PREFIX: has an invalid format',
      'POSTGRES_PORT: must be a number',
      'POSTGRES_DB: is required',
      'POSTGRES_USER: is required',
    ]);
    expect(error.message).not.toMatch(/secret/i);
  });
});

describe('isDatabaseKey', () => {
  it('accepts only database keys', () => {
    expect(isDatabaseKey('POSTGRES_PASSWORD')).toBe(true);
    expect(isDatabaseKey('AWS_SECRET_ACCESS_KEY')).toBe(false);
  });
});
