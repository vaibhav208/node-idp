// Vitest globalSetup for `pnpm test:db`: create a throwaway database next to
// the configured one, apply the migrations with `prisma migrate deploy`, hand
// its URL to the tests, and drop it at the end (even if tests fail).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { databaseUrl, loadDatabaseEnv } from '../url.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const packageDir = fileURLToPath(new URL('../..', import.meta.url));

async function adminQuery(url: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const env = loadDatabaseEnv();
  const adminUrl = databaseUrl(env);
  // Only [a-z0-9_], so it's safe to put in SQL directly.
  const name = `idp_test_${String(process.pid)}_${Date.now().toString(36)}`;

  await adminQuery(adminUrl, `CREATE DATABASE "${name}"`);
  const testUrl = databaseUrl(env, name);
  try {
    execFileSync(`${packageDir}/node_modules/.bin/prisma`, ['migrate', 'deploy'], {
      cwd: packageDir,
      env: { ...process.env, DATABASE_URL: testUrl },
      stdio: 'pipe',
    });
  } catch (error) {
    await adminQuery(adminUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    throw error;
  }

  project.provide('databaseUrl', testUrl);
  return async () => {
    await adminQuery(adminUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  };
}
