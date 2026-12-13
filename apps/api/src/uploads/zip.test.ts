import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { extractApp, UploadError } from './zip.ts';
import type { UploadErrorCode } from './zip.ts';

const pkg = '{"name":"x"}';
const zip = (files: Record<string, string>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
const codeOf = (fn: () => unknown): UploadErrorCode | undefined => {
  try {
    fn();
  } catch (error) {
    if (error instanceof UploadError) return error.code;
    throw error;
  }
  return undefined;
};

describe('extractApp', () => {
  it('extracts files and requires nothing else', () => {
    const { files, skipped } = extractApp(zip({ 'package.json': pkg, 'src/index.js': 'x' }));
    expect([...files.keys()].sort()).toEqual(['package.json', 'src/index.js']);
    expect(skipped).toEqual([]);
  });

  it('removes a single wrapping folder', () => {
    const { files } = extractApp(zip({ 'my-app/package.json': pkg, 'my-app/src/a.js': 'x' }));
    expect([...files.keys()].sort()).toEqual(['package.json', 'src/a.js']);
  });

  it('keeps folders when there are several top-level entries', () => {
    const { files } = extractApp(zip({ 'package.json': pkg, 'lib/a.js': 'x' }));
    expect(files.has('lib/a.js')).toBe(true);
  });

  it('skips OS junk, .git and uploaded workflows, and says so', () => {
    const { files, skipped } = extractApp(
      zip({
        'package.json': pkg,
        '__MACOSX/._a': 'x',
        '.DS_Store': 'x',
        '.git/config': 'x',
        '.github/workflows/evil.yml': 'x',
        '.github/dependabot.yml': 'x',
      }),
    );
    expect([...files.keys()].sort()).toEqual(['.github/dependabot.yml', 'package.json']);
    expect([...skipped].sort()).toEqual([
      '.DS_Store',
      '.git/config',
      '.github/workflows/evil.yml',
      '__MACOSX/._a',
    ]);
  });

  it.each([
    ['parent traversal', '../evil.js'],
    ['nested traversal', 'a/../../evil.js'],
    ['absolute path', '/etc/passwd'],
    ['backslash', 'a\\b.js'],
    ['drive letter', 'C:/x.js'],
    ['control character', 'a\u0001b.js'],
  ])('rejects %s', (_name, path) => {
    expect(codeOf(() => extractApp(zip({ 'package.json': pkg, [path]: 'x' })))).toBe('unsafe_path');
  });

  it('rejects names that differ only by case', () => {
    expect(codeOf(() => extractApp(zip({ 'package.json': pkg, 'A.js': '1', 'a.js': '2' })))).toBe(
      'duplicate_path',
    );
  });

  it('rejects non-zip data and truncated archives', () => {
    expect(codeOf(() => extractApp(strToU8('hello')))).toBe('not_a_zip');
    expect(codeOf(() => extractApp(zip({ 'package.json': pkg }).slice(0, 20)))).toBe('not_a_zip');
  });

  it('requires a valid package.json object', () => {
    expect(codeOf(() => extractApp(zip({ 'index.js': 'x' })))).toBe('no_package_json');
    expect(codeOf(() => extractApp(zip({ 'package.json': '{oops' })))).toBe('bad_package_json');
    expect(codeOf(() => extractApp(zip({ 'package.json': '[1]' })))).toBe('bad_package_json');
  });

  it('enforces limits before unpacking (declared sizes)', () => {
    const limits = { maxFiles: 2, maxFileBytes: 100, maxTotalBytes: 150 };
    expect(codeOf(() => extractApp(zip({ 'package.json': pkg, a: '1', b: '2' }), limits))).toBe(
      'too_many_files',
    );
    expect(codeOf(() => extractApp(zip({ 'package.json': pkg, a: 'x'.repeat(101) }), limits))).toBe(
      'file_too_large',
    );
    expect(
      codeOf(() =>
        extractApp(zip({ 'package.json': pkg, a: 'x'.repeat(90), b: 'y'.repeat(90) }), {
          ...limits,
          maxFiles: 5,
        }),
      ),
    ).toBe('archive_too_large');
  });

  it('does not inflate a zip bomb: highly compressed data is refused by declared size', () => {
    const bomb = zip({ 'package.json': pkg, 'zeros.bin': '0'.repeat(5_000_000) });
    expect(bomb.byteLength).toBeLessThan(20_000);
    expect(
      codeOf(() =>
        extractApp(bomb, { maxFiles: 10, maxFileBytes: 1_000_000, maxTotalBytes: 2_000_000 }),
      ),
    ).toBe('file_too_large');
  });

  it('error messages never contain file names', () => {
    try {
      extractApp(zip({ 'package.json': pkg, '../secret-name.js': 'x' }));
    } catch (error) {
      expect((error as Error).message).not.toContain('secret-name');
    }
  });
});
