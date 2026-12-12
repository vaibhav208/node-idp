// Unit tests only (`pnpm test`): no database needed.
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: { exclude: [...configDefaults.exclude, '**/*.db.test.ts'] },
});
