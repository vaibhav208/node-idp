import { useEffect, useState } from 'react';

import { ApiError, deleteAppConfig, getAppConfig, putAppConfig } from '../api/client.ts';
import { ConfigEditor } from './ConfigEditor.tsx';
import type { ConfigItem } from './ConfigEditor.tsx';

/** An app's variables and secrets as GitHub holds them (optional; developers and up edit). */
export function ConfigPanel({ app, canEdit }: { readonly app: string; readonly canEdit: boolean }) {
  const [items, setItems] = useState<ConfigItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getAppConfig(app, controller.signal).then(
      (c) => {
        setItems([
          ...c.variables.map((v) => ({ kind: 'variable' as const, name: v.name, value: v.value })),
          ...c.secrets.map((name) => ({ kind: 'secret' as const, name })),
        ]);
      },
      (e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof ApiError ? e.message : 'Failed to load variables and secrets.');
      },
    );
    return () => {
      controller.abort();
    };
  }, [app]);

  function replace(item: ConfigItem) {
    setItems((list) => [
      ...(list ?? []).filter((c) => !(c.kind === item.kind && c.name === item.name)),
      item.kind === 'secret' ? { kind: 'secret', name: item.name } : item,
    ]);
  }

  return (
    <section
      aria-label="Variables and secrets"
      className="mt-8 max-w-3xl rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 className="text-base font-semibold">Variables and secrets (optional)</h2>
      <p className="mb-3 mt-1 text-sm text-slate-600">
        Changes take effect on the next apply (the workflow lists the names).
      </p>
      {error ? (
        <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      {items === null ? (
        error ? null : (
          <p className="text-sm text-slate-500">Loading…</p>
        )
      ) : (
        <ConfigEditor
          items={items}
          disabled={!canEdit}
          onAdd={async (item) => {
            setError(null);
            try {
              await putAppConfig(
                app,
                item.kind === 'secret'
                  ? { secrets: { [item.name]: item.value } }
                  : { variables: { [item.name]: item.value } },
              );
              replace(item);
            } catch (e) {
              setError(e instanceof ApiError ? e.message : 'Saving failed.');
            }
          }}
          onRemove={async (item) => {
            setError(null);
            try {
              await deleteAppConfig(app, item.kind, item.name);
              setItems((list) =>
                (list ?? []).filter((c) => !(c.kind === item.kind && c.name === item.name)),
              );
            } catch (e) {
              setError(e instanceof ApiError ? e.message : 'Removing failed.');
            }
          }}
        />
      )}
    </section>
  );
}
