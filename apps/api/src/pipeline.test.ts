import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCatalog } from '@idp/pipeline-catalog';
import { generateWorkflow, resolvePipeline } from '@idp/pipeline-engine';
import { describe, expect, it } from 'vitest';

const MODULES = join(import.meta.dirname, '../../../pipeline-modules');
const hasActionlint = spawnSync('actionlint', ['-version']).status === 0;

function render() {
  const catalog = loadCatalog(MODULES);
  const resolved = resolvePipeline(catalog, [
    { id: 'upload-artifact' },
    { id: 'test' },
    { id: 'install-deps', params: { 'dev-dependencies': true } },
    { id: 'setup-node', params: { 'node-version': '22' } },
    { id: 'build' },
  ]);
  if (!resolved.ok) throw new Error(resolved.problems.join('; '));
  return generateWorkflow({
    app: 'hello',
    steps: resolved.steps,
    targets: [
      { environment: 'dev', server: 'web-1', port: 3001, memoryMb: 128 },
      { environment: 'prod', server: 'web-2', port: 3001, memoryMb: 256 },
    ],
    platformRepo: 'vaibhav208/node-idp',
    modulesRef: 'modules-v0.2.0',
  });
}

describe('pipeline from the real module catalogue', () => {
  it('renders the chosen modules in stage order, then the deploy calls', () => {
    const text = render();
    const order = ['setup-node', 'install-deps', 'test', 'build', 'upload-artifact'].map((id) =>
      text.indexOf(`pipeline-modules/${id}@modules-v0.2.0`),
    );
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).toContain('node-version: "22"');
    expect(text).toContain('dev-dependencies: "true"');
    expect(text.indexOf('deploy-dev:')).toBeLessThan(text.indexOf('deploy-prod:'));
  });

  // CI installs actionlint; on a machine without it the check is skipped.
  it.skipIf(!hasActionlint && !process.env.CI)('passes actionlint', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-'));
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    const file = join(dir, '.github/workflows/deploy.yml');
    writeFileSync(file, render());
    // Remote workflow/action refs can't be resolved offline; everything else is checked.
    const result = spawnSync('actionlint', ['-no-color', file], { encoding: 'utf8' });
    expect(result.stdout + result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
