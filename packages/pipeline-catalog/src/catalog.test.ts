import { describe, expect, it } from 'vitest';
import { buildCatalog, CatalogError } from './catalog.ts';

const base = { name: 'X', description: 'x', stage: 'quality' };
const entry = (id: string, extra: Record<string, unknown> = {}, source = id) => ({
  source,
  manifest: { id, ...base, ...extra },
});
const problemsOf = (entries: Parameters<typeof buildCatalog>[0]) => {
  try {
    buildCatalog(entries);
  } catch (error) {
    if (error instanceof CatalogError) return error.problems.join('\n');
    throw error;
  }
  return '';
};

describe('buildCatalog', () => {
  it('accepts valid modules and defaults requires/params/repeatable', () => {
    const { modules } = buildCatalog([entry('lint'), entry('test', { requires: ['lint'] })]);
    expect(modules.get('lint')).toMatchObject({ requires: [], params: {}, repeatable: false });
  });

  it('rejects unknown keys (typos must not pass silently)', () => {
    expect(problemsOf([entry('lint', { stge: 'build' })])).toContain('lint');
  });

  it.each([
    ['folder name differs from id', [entry('lint', {}, 'other')], 'must equal the folder name'],
    ['duplicate id', [entry('lint'), entry('lint')], 'duplicate'],
    ['unknown requirement', [entry('lint', { requires: ['nope'] })], 'unknown module'],
    ['self requirement', [entry('lint', { requires: ['lint'] })], 'cannot require itself'],
    [
      'requirement in a later stage',
      [entry('lint', { requires: ['build'] }), entry('build', { stage: 'build' })],
      'runs later',
    ],
    [
      'circular requirement',
      [entry('aa', { requires: ['bb'] }), entry('bb', { requires: ['aa'] })],
      'circular',
    ],
    ['bad id', [entry('Lint!')], 'id'],
  ])('rejects: %s', (_name, entries, expected) => {
    expect(problemsOf(entries)).toContain(expected);
  });

  it.each([
    [
      'default of the wrong type',
      { type: 'boolean', description: 'd', default: 'yes' },
      'default must match type',
    ],
    [
      'default outside options',
      { type: 'string', description: 'd', default: 'c', options: ['a', 'b'] },
      'one of options',
    ],
    [
      'free string without pattern',
      { type: 'string', description: 'd', default: 'a' },
      'options or a pattern',
    ],
    [
      'min on a string',
      { type: 'string', description: 'd', default: 'a', options: ['a'], min: 1 },
      'number params only',
    ],
  ])('rejects param: %s', (_name, param, expected) => {
    expect(problemsOf([entry('lint', { params: { p: param } })])).toContain(expected);
  });
});
