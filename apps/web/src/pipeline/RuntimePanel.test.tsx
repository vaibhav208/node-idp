import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RuntimePanel } from './RuntimePanel.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );

describe('RuntimePanel', () => {
  it('lists settings, sends a secret to the runtime route, and shows only its name afterwards', async () => {
    const calls: { method: string; url: string; body: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : '' });
        if (method === 'PUT')
          return json(200, {
            items: [
              { name: 'LOG_LEVEL', secret: false, value: 'debug' },
              { name: 'DB_PASSWORD', secret: true, value: null },
            ],
          });
        return json(200, { items: [{ name: 'LOG_LEVEL', secret: false, value: 'debug' }] });
      }),
    );
    render(<RuntimePanel app="hello" env="dev" canEdit />);
    await screen.findByText('LOG_LEVEL');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'secret' } });
    fireEvent.change(screen.getByPlaceholderText('API_URL'), { target: { value: 'DB_PASSWORD' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'hunter2-value' } });
    fireEvent.click(screen.getByRole('button', { name: /add/i }));
    await screen.findByText('DB_PASSWORD');
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.url).toBe('/api/apps/hello/environments/dev/runtime-config');
    expect(JSON.parse(put?.body ?? '{}')).toEqual({
      variables: {},
      secrets: { DB_PASSWORD: 'hunter2-value' },
    });
    expect(document.body.textContent).not.toContain('hunter2-value');
  });

  it('is read-only for viewers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json(200, { items: [] })),
    );
    render(<RuntimePanel app="hello" env="dev" canEdit={false} />);
    const input = await screen.findByPlaceholderText('API_URL');
    expect((input as HTMLInputElement).disabled).toBe(true);
  });
});
