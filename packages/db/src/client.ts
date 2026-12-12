import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

/**
 * Prisma client on the node-postgres driver adapter (Prisma 7 has no Rust
 * query engine). Call `$disconnect()` when the process shuts down.
 *
 * @example createPrismaClient(databaseUrl(loadDatabaseEnv()))
 */
export function createPrismaClient(url: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}
