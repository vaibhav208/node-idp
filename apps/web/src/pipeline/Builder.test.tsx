import type { ModuleInfo } from '@idp/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { Builder, newEntry } from './Builder.tsx';
import type { PipelineEntry } from './Builder.tsx';

const MODULES: ModuleInfo[] = [
  {
    id: 'setup-node',
    name: 'Set up Node.js',
    description: 'Node',
    stage: 'setup',
    requires: [],
    repeatable: false,
    params: {
      'node-version': { type: 'string', description: 'v', default: '24', options: ['22', '24'] },
    },
  },
  {
    id: 'install-deps',
    name: 'Install dependencies',
    description: 'npm ci',
    stage: 'install',
    requires: ['setup-node'],
    repeatable: false,
    params: { 'dev-dependencies': { type: 'boolean', description: 'dev', default: false } },
  },
  {
    id: 'test',
    name: 'Test',
    description: 't',
    stage: 'quality',
    requires: [],
    repeatable: false,
    params: {},
  },
];

afterEach(cleanup);

/** Keeps the entries in state and reports every change, so tests can assert on the latest list. */
function Harness({
  initial,
  onEntries,
  disabled,
}: {
  initial: PipelineEntry[];
  onEntries: (entries: PipelineEntry[]) => void;
  disabled: boolean;
}) {
  const [entries, setEntries] = useState(initial);
  useEffect(() => {
    onEntries(entries);
  }, [entries, onEntries]);
  return <Builder modules={MODULES} entries={entries} onChange={setEntries} disabled={disabled} />;
}
let current: PipelineEntry[] = [];
const record = (entries: PipelineEntry[]) => {
  current = entries;
};
const ids = () => current.map((e) => e.id);
const setup = (initial: PipelineEntry[] = [], disabled = false) =>
  render(<Harness initial={initial} onEntries={record} disabled={disabled} />);

/** The pipeline card numbered `n` (1-based). */
function card(n: number): HTMLElement {
  const found = screen
    .getAllByRole('listitem')
    .find((li) => li.textContent.startsWith(`${String(n)}. `));
  if (!found) throw new Error(`no card ${String(n)}`);
  return found;
}

describe('Builder', () => {
  it('adds a module with the Add button, and blocks a second copy of a non-repeatable one', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add Test' }));
    expect(ids()).toEqual(['test']);
    expect(screen.getByRole('button', { name: 'Add Test' })).toHaveProperty('disabled', true);
    expect(screen.getByText('Added')).toBeDefined();
  });

  it('adds a module dropped onto the pipeline at the drop position', () => {
    setup([newEntry('setup-node'), newEntry('test')]);
    const second = card(2);
    fireEvent.drop(second, {
      dataTransfer: {
        getData: (t: string) => (t === 'application/x-idp-module' ? 'install-deps' : ''),
      },
    });
    expect(ids()).toEqual(['setup-node', 'install-deps', 'test']);
  });

  it('moves entries up and down, and removes them', () => {
    setup([newEntry('setup-node'), newEntry('install-deps'), newEntry('test')]);
    fireEvent.click(screen.getByRole('button', { name: 'Move Test up' }));
    expect(ids()).toEqual(['setup-node', 'test', 'install-deps']);
    fireEvent.click(screen.getByRole('button', { name: 'Move Set up Node.js down' }));
    expect(ids()).toEqual(['test', 'setup-node', 'install-deps']);
    expect(screen.getByRole('button', { name: 'Move Test up' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Set up Node.js' }));
    expect(ids()).toEqual(['test', 'install-deps']);
  });

  it('reorders by dragging a card onto another', () => {
    setup([newEntry('setup-node'), newEntry('install-deps'), newEntry('test')]);
    const last = card(3);
    fireEvent.drop(last, {
      dataTransfer: { getData: (t: string) => (t === 'application/x-idp-entry' ? '0' : '') },
    });
    expect(ids()).toEqual(['install-deps', 'setup-node', 'test']);
  });

  it('edits parameters: dropdown, checkbox, defaults shown when unset', () => {
    setup([newEntry('setup-node'), newEntry('install-deps')]);
    const select = screen.getByLabelText<HTMLSelectElement>('Set up Node.js: node-version');
    expect(select.value).toBe('24');
    fireEvent.change(select, { target: { value: '22' } });
    expect(current[0]?.params).toEqual({ 'node-version': '22' });

    const box = screen.getByLabelText<HTMLInputElement>('Install dependencies: dev-dependencies');
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(current[1]?.params).toEqual({ 'dev-dependencies': true });
  });

  it('does nothing when disabled (viewers)', () => {
    setup([newEntry('test')], true);
    expect(screen.getByRole('button', { name: 'Remove Test' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Add Set up Node.js' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.drop(card(1), {
      dataTransfer: {
        getData: (t: string) => (t === 'application/x-idp-module' ? 'setup-node' : ''),
      },
    });
    expect(ids()).toEqual(['test']);
  });
});
