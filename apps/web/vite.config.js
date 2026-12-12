// Vite config for the IDP web UI. Plain JS (like eslint.config.js) so it needs
// no Node types in the browser tsconfig.
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig(({ mode }) => {
  // Only API_* and WEB_* keys are read from the repo's .env: no secrets reach
  // the config, and nothing from .env is exposed to the browser bundle.
  const env = loadEnv(mode, repoRoot, ['API_', 'WEB_']);
  const apiTarget = `http://${env.API_HOST ?? '127.0.0.1'}:${env.API_PORT ?? '3000'}`;
  // The browser calls /api/*; the dev server forwards it to the API without /api.
  const proxy = {
    '/api': { target: apiTarget, rewrite: (path) => path.replace(/^\/api/, '') },
  };

  return {
    plugins: [react(), tailwindcss()],
    server: { host: '127.0.0.1', port: Number(env.WEB_PORT ?? 5173), strictPort: true, proxy },
    preview: { host: '127.0.0.1', port: Number(env.WEB_PORT ?? 5173), strictPort: true, proxy },
    build: { sourcemap: true },
    test: { environment: 'jsdom', restoreMocks: true },
  };
});
