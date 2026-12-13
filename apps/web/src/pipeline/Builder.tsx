import type { ModuleInfo } from '@idp/contracts';
import { useState } from 'react';

export type ParamValue = string | number | boolean;

/** One module in the pipeline being arranged. `key` only identifies the card in the list. */
export interface PipelineEntry {
  readonly key: string;
  readonly id: string;
  readonly params: Readonly<Record<string, ParamValue>>;
}

let counter = 0;
export const newEntry = (
  id: string,
  params: Readonly<Record<string, ParamValue>> = {},
): PipelineEntry => ({
  key: `m${String(++counter)}`,
  id,
  params,
});

const DRAG_MODULE = 'application/x-idp-module';
const DRAG_ENTRY = 'application/x-idp-entry';

interface BuilderProps {
  readonly modules: readonly ModuleInfo[];
  readonly entries: readonly PipelineEntry[];
  readonly onChange: (entries: PipelineEntry[]) => void;
  readonly disabled?: boolean;
}

/** Arrange CI/CD modules: add from the palette (click or drag), reorder, remove, set parameters. */
export function Builder({ modules, entries, onChange, disabled = false }: BuilderProps) {
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const byId = new Map(modules.map((m) => [m.id, m]));
  const present = new Set(entries.map((e) => e.id));

  function insert(id: string, at: number) {
    const next = [...entries];
    next.splice(at, 0, newEntry(id));
    onChange(next);
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= entries.length || from === to) return;
    const next = [...entries];
    const [item] = next.splice(from, 1);
    if (item) next.splice(to, 0, item);
    onChange(next);
  }
  function setParam(index: number, name: string, value: ParamValue) {
    onChange(
      entries.map((e, i) => (i === index ? { ...e, params: { ...e.params, [name]: value } } : e)),
    );
  }
  function drop(event: React.DragEvent, at: number) {
    event.preventDefault();
    setOverIndex(null);
    if (disabled) return;
    const moduleId = event.dataTransfer.getData(DRAG_MODULE);
    const from = event.dataTransfer.getData(DRAG_ENTRY);
    if (moduleId && byId.has(moduleId)) insert(moduleId, at);
    else if (from !== '') move(Number(from), at > Number(from) ? at - 1 : at);
  }

  return (
    <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
      <section aria-label="Available modules">
        <h3 className="mb-2 text-sm font-medium text-slate-700">Modules</h3>
        <ul className="space-y-2">
          {modules.map((m) => {
            const blocked = !m.repeatable && present.has(m.id);
            return (
              <li
                key={m.id}
                draggable={!disabled && !blocked}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_MODULE, m.id);
                }}
                className="rounded-md border border-slate-200 bg-white p-3 text-sm"
              >
                <p className="font-medium">{m.name}</p>
                <p className="mt-0.5 text-xs text-slate-600">{m.description}</p>
                <button
                  type="button"
                  disabled={disabled || blocked}
                  onClick={() => {
                    insert(m.id, entries.length);
                  }}
                  aria-label={`Add ${m.name}`}
                  className="mt-2 rounded border border-slate-300 px-2 py-0.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  {blocked ? 'Added' : 'Add'}
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-label="Pipeline">
        <h3 className="mb-2 text-sm font-medium text-slate-700">
          Pipeline{' '}
          <span className="font-normal text-slate-500">(drag modules here, or use Add)</span>
        </h3>
        <ol
          onDragOver={(e) => {
            e.preventDefault();
          }}
          onDrop={(e) => {
            drop(e, entries.length);
          }}
          className="min-h-24 space-y-2 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-2"
        >
          {entries.length === 0 ? (
            <li className="p-4 text-center text-sm text-slate-500">Nothing here yet.</li>
          ) : null}
          {entries.map((entry, index) => {
            const info = byId.get(entry.id);
            return (
              <li
                key={entry.key}
                draggable={!disabled}
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_ENTRY, String(index));
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOverIndex(index);
                }}
                onDragLeave={() => {
                  setOverIndex(null);
                }}
                onDrop={(e) => {
                  e.stopPropagation();
                  drop(e, index);
                }}
                className={`rounded-md border bg-white p-3 text-sm ${
                  overIndex === index ? 'border-teal-600' : 'border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">
                    {index + 1}. {info?.name ?? entry.id}
                  </span>
                  <span className="flex gap-1">
                    <button
                      type="button"
                      disabled={disabled || index === 0}
                      aria-label={`Move ${info?.name ?? entry.id} up`}
                      onClick={() => {
                        move(index, index - 1);
                      }}
                      className="rounded border border-slate-300 px-2 text-xs disabled:opacity-40"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={disabled || index === entries.length - 1}
                      aria-label={`Move ${info?.name ?? entry.id} down`}
                      onClick={() => {
                        move(index, index + 1);
                      }}
                      className="rounded border border-slate-300 px-2 text-xs disabled:opacity-40"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`Remove ${info?.name ?? entry.id}`}
                      onClick={() => {
                        onChange(entries.filter((_, i) => i !== index));
                      }}
                      className="rounded border border-red-300 px-2 text-xs text-red-700 disabled:opacity-40"
                    >
                      Remove
                    </button>
                  </span>
                </div>
                {info && Object.keys(info.params).length > 0 ? (
                  <div className="mt-2 space-y-2">
                    {Object.entries(info.params).map(([name, spec]) => {
                      const value = entry.params[name] ?? spec.default;
                      const label = `${info.name}: ${name}`;
                      return (
                        <label key={name} className="flex items-center gap-2 text-xs">
                          <span className="w-32 text-slate-600" title={spec.description}>
                            {name}
                          </span>
                          {spec.options ? (
                            <select
                              aria-label={label}
                              disabled={disabled}
                              value={String(value)}
                              onChange={(e) => {
                                setParam(index, name, e.target.value);
                              }}
                              className="rounded border border-slate-300 px-2 py-1"
                            >
                              {spec.options.map((o) => (
                                <option key={o} value={o}>
                                  {o}
                                </option>
                              ))}
                            </select>
                          ) : spec.type === 'boolean' ? (
                            <input
                              type="checkbox"
                              aria-label={label}
                              disabled={disabled}
                              checked={value === true}
                              onChange={(e) => {
                                setParam(index, name, e.target.checked);
                              }}
                            />
                          ) : spec.type === 'number' ? (
                            <input
                              type="number"
                              aria-label={label}
                              disabled={disabled}
                              value={Number(value)}
                              min={spec.min}
                              max={spec.max}
                              onChange={(e) => {
                                setParam(index, name, Number(e.target.value));
                              }}
                              className="w-24 rounded border border-slate-300 px-2 py-1"
                            />
                          ) : (
                            <input
                              type="text"
                              aria-label={label}
                              disabled={disabled}
                              value={String(value)}
                              onChange={(e) => {
                                setParam(index, name, e.target.value);
                              }}
                              className="rounded border border-slate-300 px-2 py-1"
                            />
                          )}
                        </label>
                      );
                    })}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
