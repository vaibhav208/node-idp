// Queue tests against real pg-boss on a throwaway, freshly migrated database.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    globalSetup: ['../db/src/testing/global-setup.ts'],
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
