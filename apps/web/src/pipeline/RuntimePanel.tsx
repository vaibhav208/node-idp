import { useEffect, useState } from 'react';

import {
  ApiError,
  deleteRuntimeConfig,
  getRuntimeConfig,
  putRuntimeConfig,
} from '../api/client.ts';
import { ConfigEditor } from './ConfigEditor.tsx';
import type { ConfigItem } from './ConfigEditor.tsx';

/** Settings the running app gets as environment variables (applied on the next deploy). */
export function RuntimePanel({
  app,
  env,
  canEdit,
}: {
  readonly app: string;
  readonly env: string;
  readonly canEdit: boolean;
}) {
  const [items, setItems] = useState<ConfigItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getRuntimeConfig(app, env, controller.signal).then(
      (c) => {
        setItems(
          c.items.map((i) =>
            i.secret
              ? { kind: 'secret' as const, name: i.name }
              : { kind: 'variable' as const, name: i.name, value: i.value ?? '' },
          ),
        );
      },
      (e: unknown) => {
        if (!controller.signal.aborted)
          setError(e instanceof ApiError ? e.message : 'Failed to load runtime settings.');
      },
    );
    return () => {
      controller.abort();
    };
  }, [app, env]);

  return (
    <section
      aria-label="Runtime settings"
      className="mt-8 max-w-3xl rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 className="text-base font-semibold">Runtime settings for {env} (optional)</h2>
      <p className="mb-3 mt-1 text-sm text-slate-600">
        Environment variables for the running app (secrets are encrypted). They reach the server on
        the next deploy. PORT and NODE_ENV are set by the platform.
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
              const r = await putRuntimeConfig(
                app,
                env,
                item.kind === 'secret'
                  ? { variables: {}, secrets: { [item.name]: item.value } }
                  : { variables: { [item.name]: item.value }, secrets: {} },
              );
              setItems(
                r.items.map((i) =>
                  i.secret
                    ? { kind: 'secret' as const, name: i.name }
                    : { kind: 'variable' as const, name: i.name, value: i.value ?? '' },
                ),
              );
            } catch (e) {
              setError(e instanceof ApiError ? e.message : 'Saving failed.');
            }
          }}
          onRemove={async (item) => {
            setError(null);
            try {
              await deleteRuntimeConfig(app, env, item.name);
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
