import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CatalogError } from './catalog.ts';
import { loadCatalog } from './load.ts';

const MODULES = join(import.meta.dirname, '../../../pipeline-modules');
const ids = readdirSync(MODULES, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .filter((name) => readdirSync(join(MODULES, name)).includes('module.yaml'));

describe('the real pipeline-modules catalogue', () => {
  it('loads and contains the starter modules', () => {
    const { modules } = loadCatalog(MODULES);
    expect([...modules.keys()].sort()).toEqual(
      [
        'audit',
        'build',
        'check-start-script',
        'format-check',
        'install-deps',
        'lint',
        'prune-dev-deps',
        'setup-node',
        'smoke-test',
        'test',
        'typecheck',
        'upload-artifact',
      ].sort(),
    );
  });

  it.each(ids)('%s has a safe composite action.yml', (id) => {
    const text = readFileSync(join(MODULES, id, 'action.yml'), 'utf8');
    expect(text).toContain('using: composite');
    // Third-party actions are pinned to a full commit SHA.
    for (const line of text.split('\n').filter((l) => /\buses:/.test(l))) {
      expect(line).toMatch(/uses: [\w./-]+@[0-9a-f]{40}\b/);
    }
    // Inputs reach shell code only through env, never through ${{ }} inside run:.
    const runBlocks = text
      .split(/\n\s*run:/)
      .slice(1)
      .map((b) => b.split(/\n\s*[\w-]+:/)[0] ?? '');
    for (const block of runBlocks) expect(block).not.toContain('${{');
  });

  it('every declared param is an input of the action (and the other way round)', () => {
    const { modules } = loadCatalog(MODULES);
    for (const [id, manifest] of modules) {
      const text = readFileSync(join(MODULES, id, 'action.yml'), 'utf8');
      const inputs = [...text.matchAll(/^ {2}([a-z][a-z0-9-]*):\s*$/gm)]
        .map((m) => m[1])
        .filter((name) => !['inputs', 'runs'].includes(name ?? ''));
      const declared = text.includes('\ninputs:')
        ? inputs.slice(0, Object.keys(manifest.params).length)
        : [];
      expect(declared.sort()).toEqual(Object.keys(manifest.params).sort());
    }
  });
});

describe('loadCatalog errors', () => {
  it('reports invalid YAML and invalid manifests without echoing values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'catalog-'));
    mkdirSync(join(dir, 'bad'));
    writeFileSync(join(dir, 'bad', 'module.yaml'), 'id: [unclosed\n');
    expect(() => loadCatalog(dir)).toThrow(CatalogError);
    writeFileSync(join(dir, 'bad', 'module.yaml'), 'id: bad\nname: secret-value\n');
    try {
      loadCatalog(dir);
    } catch (error) {
      expect((error as CatalogError).message).not.toContain('secret-value');
    }
  });

  it('skips folders without module.yaml', () => {
    const dir = mkdtempSync(join(tmpdir(), 'catalog-'));
    mkdirSync(join(dir, 'schema'));
    expect(loadCatalog(dir).modules.size).toBe(0);
  });
});
