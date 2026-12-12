// Prisma 7 config. The datasource URL is built from POSTGRES_* in the repo's
// .env (nothing else is read from it), unless DATABASE_URL is set (the test
// setup uses that for its throwaway database).
import { ConfigError } from '@idp/config';
import { defineConfig } from 'prisma/config';
import { databaseUrl, loadDatabaseEnv } from './src/url.ts';

function resolveUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    return databaseUrl(loadDatabaseEnv());
  } catch (error) {
    // `prisma generate` needs no database, so a missing .env is fine for it;
    // commands that need one fail with Prisma's own "no datasource" error.
    if (error instanceof ConfigError) return undefined;
    throw error;
  }
}

const url = resolveUrl();

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  ...(url ? { datasource: { url } } : {}),
});
