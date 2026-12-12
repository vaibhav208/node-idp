// Database integration tests (`pnpm test:db`): a throwaway database is
// created and migrated in globalSetup, and dropped afterwards.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    globalSetup: ['./src/testing/global-setup.ts'],
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
