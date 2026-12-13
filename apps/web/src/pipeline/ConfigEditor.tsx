import { configName } from '@idp/contracts';
import { useState } from 'react';
import type { KeyboardEvent } from 'react';

export interface ConfigItem {
  readonly kind: 'variable' | 'secret';
  readonly name: string;
  /** Variables show their value; secret values are never shown (or known, once saved). */
  readonly value?: string;
}

export interface ConfigEditorProps {
  readonly items: readonly ConfigItem[];
  readonly onAdd: (item: ConfigItem & { readonly value: string }) => void | Promise<void>;
  readonly onRemove: (item: ConfigItem) => void | Promise<void>;
  readonly disabled?: boolean;
}

const field = 'rounded-md border border-slate-300 px-3 py-2 text-sm';

/** Optional variables and secrets for the app's pipeline. Nothing here is required. */
export function ConfigEditor({ items, onAdd, onRemove, disabled = false }: ConfigEditorProps) {
  const [kind, setKind] = useState<'variable' | 'secret'>('variable');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const nameProblem =
    name === ''
      ? null
      : configName.safeParse(name).success
        ? null
        : 'Use A-Z, 0-9 and _ (not GITHUB_ or IDP_ prefixes).';
  const canAdd = !disabled && !busy && name !== '' && nameProblem === null && value !== '';

  async function add() {
    if (!canAdd) return;
    setBusy(true);
    try {
      await onAdd({ kind, name, value });
      setName('');
      setValue('');
    } finally {
      setBusy(false);
    }
  }

  // This sits inside bigger forms: Enter adds the entry, it never submits the page.
  function onEnter(event: KeyboardEvent) {
    if (event.key !== 'Enter' || (event.target as HTMLElement).tagName === 'BUTTON') return;
    event.preventDefault();
    void add();
  }

  return (
    <div>
      {items.length === 0 ? (
        <p className="text-sm text-slate-500">None added. You can skip this.</p>
      ) : (
        <ul className="mb-3 divide-y divide-slate-200 rounded-md border border-slate-200 bg-white text-sm">
          {items.map((item) => (
            <li key={`${item.kind}:${item.name}`} className="flex items-center gap-3 px-3 py-2">
              <span className="w-16 text-xs uppercase text-slate-500">{item.kind}</span>
              <span className="font-mono">{item.name}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-slate-600">
                {item.kind === 'secret' ? '••••••••' : item.value}
              </span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => void onRemove(item)}
                className="text-red-700 hover:underline disabled:text-slate-400 disabled:no-underline"
              >
                Remove {item.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div
        role="group"
        aria-label="Add variable or secret"
        onKeyDown={onEnter}
        className="flex flex-wrap items-end gap-3"
      >
        <label className="text-sm">
          <span className="mb-1 block text-slate-600">Type</span>
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value === 'secret' ? 'secret' : 'variable');
            }}
            disabled={disabled}
            className={field}
          >
            <option value="variable">Variable</option>
            <option value="secret">Secret</option>
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-slate-600">Name</span>
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            disabled={disabled}
            placeholder="API_URL"
            spellCheck={false}
            className={`${field} font-mono`}
          />
        </label>
        <label className="min-w-48 flex-1 text-sm">
          <span className="mb-1 block text-slate-600">Value</span>
          <input
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
            }}
            type={kind === 'secret' ? 'password' : 'text'}
            autoComplete="off"
            disabled={disabled}
            className={`${field} w-full font-mono`}
          />
        </label>
        <button
          type="button"
          onClick={() => void add()}
          disabled={!canAdd}
          className="rounded-md border border-teal-700 px-4 py-2 text-sm font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-50"
        >
          Add
        </button>
      </div>
      {nameProblem ? <p className="mt-1 text-sm text-amber-800">{nameProblem}</p> : null}
      <p className="mt-2 text-xs text-slate-500">
        Available to the pipeline&apos;s build job as environment variables of the same name.
        Secrets are encrypted and sent straight to GitHub; the platform never stores or shows them.
      </p>
    </div>
  );
}
