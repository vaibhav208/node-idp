// Database integration tests (`pnpm test:db`): reuses @idp/db's globalSetup,
// which creates and migrates a throwaway database and drops it afterwards.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    globalSetup: ['../../packages/db/src/testing/global-setup.ts'],
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
