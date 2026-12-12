import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseEnv, readEnvFile } from './env-file.ts';

describe('parseEnv', () => {
  it('follows the same rules as scripts/lib/common.sh', () => {
    const text = [
      '# a comment',
      'A=plain',
      'export B="quoted # not a comment"',
      'C=val # comment\r',
      'D=',
      'E=#c',
      "F='single'",
      '  G = spaced ',
      'H=a#b',
      'A=last',
      'not a line',
    ].join('\n');

    expect(parseEnv(text)).toEqual({
      A: 'last',
      B: 'quoted # not a comment',
      C: 'val',
      F: 'single',
      G: 'spaced',
      H: 'a#b',
    });
  });

  it('lets a later empty value unset an earlier one', () => {
    expect(parseEnv('X=1\nX=\n')).toEqual({});
  });
});

describe('readEnvFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'idp-config-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns only the keys the predicate accepts', () => {
    const file = join(dir, '.env');
    writeFileSync(file, 'POSTGRES_DB=idp\nAWS_SECRET_ACCESS_KEY=never-read\n');

    expect(readEnvFile(file, (key) => key.startsWith('POSTGRES_'))).toEqual({ POSTGRES_DB: 'idp' });
  });

  it('returns {} when the file does not exist', () => {
    expect(readEnvFile(join(dir, 'missing.env'))).toEqual({});
  });
});
