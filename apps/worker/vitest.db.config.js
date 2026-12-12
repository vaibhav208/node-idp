// Worker tests against a throwaway database (pnpm test:db). Files run one after
// another: they all read and write the same outbox table.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    globalSetup: ['../../packages/db/src/testing/global-setup.ts'],
    fileParallelism: false,
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
