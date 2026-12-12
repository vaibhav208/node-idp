import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { databaseUrl, loadDatabaseEnv } from './url.ts';

const db = {
  POSTGRES_HOST: '127.0.0.1',
  POSTGRES_PORT: 5432,
  POSTGRES_DB: 'idp',
  POSTGRES_USER: 'idp',
  POSTGRES_PASSWORD: 'p@ss:w/rd#?',
};

describe('databaseUrl', () => {
  it('URL-encodes credentials and the database name', () => {
    const url = databaseUrl(db, 'idp test');

    expect(url).toBe('postgresql://idp:p%40ss%3Aw%2Frd%23%3F@127.0.0.1:5432/idp%20test');
    expect(decodeURIComponent(new URL(url).password)).toBe(db.POSTGRES_PASSWORD);
  });

  it('brackets IPv6 hosts', () => {
    expect(databaseUrl({ ...db, POSTGRES_HOST: '::1' })).toContain('@[::1]:5432/');
  });
});

describe('loadDatabaseEnv', () => {
  const dir = mkdtempSync(join(tmpdir(), 'idp-db-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads POSTGRES_* from the file and ignores other keys', () => {
    const file = join(dir, '.env');
    writeFileSync(
      file,
      'POSTGRES_DB=a\nPOSTGRES_USER=b\nPOSTGRES_PASSWORD=c\nAWS_SECRET_ACCESS_KEY=x\n',
    );

    expect(loadDatabaseEnv(file)).toEqual({
      POSTGRES_HOST: '127.0.0.1',
      POSTGRES_PORT: 5432,
      POSTGRES_DB: 'a',
      POSTGRES_USER: 'b',
      POSTGRES_PASSWORD: 'c',
    });
  });
});
