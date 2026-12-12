// Integration tests against a throwaway, freshly migrated database
// (see testing/global-setup.ts). Constraint tests use raw SQL through pg so
// they assert the database itself enforces each rule, with its SQLSTATE.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPrismaClient } from './client.ts';

const SQLSTATE = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  checkViolation: '23514',
  restrictViolation: '23001',
} as const;

const url = inject('databaseUrl');
const sql = new pg.Pool({ connectionString: url, max: 2 });
const prisma = createPrismaClient(url);

afterAll(async () => {
  await prisma.$disconnect();
  await sql.end();
});

let counter = 0;
const unique = (prefix: string): string => `${prefix}-${String(++counter)}`;

async function expectSqlState(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

async function insertAccount(accountId = String(100000000000 + ++counter)): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(
    `INSERT INTO inventory.aws_accounts (account_id, name, region)
     VALUES ($1, 'test', 'ap-south-1') RETURNING id`,
    [accountId],
  );
  return rows[0]?.id ?? '';
}

async function insertApplication(name = unique('app')): Promise<string> {
  const { rows } = await sql.query<{ id: string }>(
    'INSERT INTO apps.applications (name) VALUES ($1) RETURNING id',
    [name],
  );
  return rows[0]?.id ?? '';
}

interface EnvironmentRow {
  applicationId: string;
  serverId: string;
  name?: string;
  port?: number;
  deployPath?: string;
  memoryMb?: number;
  domain?: string | null;
}

function insertEnvironment(row: EnvironmentRow): Promise<pg.QueryResult> {
  return sql.query(
    `INSERT INTO apps.environments (application_id, name, server_id, port, deploy_path, memory_mb, domain)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      row.applicationId,
      row.name ?? 'prod',
      row.serverId,
      row.port ?? 3000,
      row.deployPath ?? `/var/www/idp/${unique('app')}`,
      row.memoryMb ?? 256,
      row.domain ?? null,
    ],
  );
}

describe('schemas and IDs', () => {
  it('creates one Postgres schema per module', async () => {
    const { rows } = await sql.query<{ nspname: string }>(
      `SELECT nspname FROM pg_namespace
       WHERE nspname IN ('identity', 'inventory', 'apps', 'audit', 'events') ORDER BY nspname`,
    );

    expect(rows.map((r) => r.nspname)).toEqual([
      'apps',
      'audit',
      'events',
      'identity',
      'inventory',
    ]);
  });

  it('generates time-ordered uuidv7 IDs through the Prisma client', async () => {
    const first = await prisma.application.create({ data: { name: unique('ids') } });
    const second = await prisma.application.create({ data: { name: unique('ids') } });

    expect(first.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(first.id < second.id).toBe(true);
  });

  it('uses foreign keys only inside a module', async () => {
    const { rows } = await sql.query<{ from_schema: string; to_schema: string }>(
      `SELECT src.nspname AS from_schema, dst.nspname AS to_schema
       FROM pg_constraint c
       JOIN pg_class sc ON sc.oid = c.conrelid JOIN pg_namespace src ON src.oid = sc.relnamespace
       JOIN pg_class dc ON dc.oid = c.confrelid JOIN pg_namespace dst ON dst.oid = dc.relnamespace
       WHERE c.contype = 'f'`,
    );

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.to_schema).toBe(row.from_schema);
  });
});

describe('unique constraints on environments', () => {
  it('rejects a second app on the same server port', async () => {
    const serverId = randomUUID();
    await insertEnvironment({ applicationId: await insertApplication(), serverId, port: 4000 });

    await expectSqlState(
      insertEnvironment({ applicationId: await insertApplication(), serverId, port: 4000 }),
      SQLSTATE.uniqueViolation,
    );
  });

  it('rejects the same deploy path twice on one server', async () => {
    const serverId = randomUUID();
    const deployPath = `/var/www/idp/${unique('path')}`;
    await insertEnvironment({
      applicationId: await insertApplication(),
      serverId,
      port: 4001,
      deployPath,
    });

    await expectSqlState(
      insertEnvironment({
        applicationId: await insertApplication(),
        serverId,
        port: 4002,
        deployPath,
      }),
      SQLSTATE.uniqueViolation,
    );
  });

  it('rejects a domain used twice but allows many environments without one', async () => {
    const domain = `${unique('site')}.example.com`;
    await insertEnvironment({
      applicationId: await insertApplication(),
      serverId: randomUUID(),
      domain,
    });
    await insertEnvironment({ applicationId: await insertApplication(), serverId: randomUUID() });
    await insertEnvironment({ applicationId: await insertApplication(), serverId: randomUUID() });

    await expectSqlState(
      insertEnvironment({
        applicationId: await insertApplication(),
        serverId: randomUUID(),
        domain,
      }),
      SQLSTATE.uniqueViolation,
    );
  });

  it('allows the same port on different servers', async () => {
    await insertEnvironment({
      applicationId: await insertApplication(),
      serverId: randomUUID(),
      port: 5000,
    });
    await expect(
      insertEnvironment({
        applicationId: await insertApplication(),
        serverId: randomUUID(),
        port: 5000,
      }),
    ).resolves.toBeDefined();
  });
});

describe('CHECK constraints', () => {
  it.each([
    ['Upper', 'uppercase'],
    ['ab', 'too short'],
    ['1app', 'starts with a digit'],
    ['a'.repeat(41), 'too long'],
    ['my_app', 'underscore'],
  ])('rejects application name %j (%s)', async (name) => {
    await expectSqlState(insertApplication(name), SQLSTATE.checkViolation);
  });

  it.each([80, 1023, 65536])('rejects port %i', async (port) => {
    await expectSqlState(
      insertEnvironment({ applicationId: await insertApplication(), serverId: randomUUID(), port }),
      SQLSTATE.checkViolation,
    );
  });

  it.each([1024, 65535])('accepts port %i', async (port) => {
    await expect(
      insertEnvironment({ applicationId: await insertApplication(), serverId: randomUUID(), port }),
    ).resolves.toBeDefined();
  });

  it.each([0, -1])('rejects memory_mb %i', async (memoryMb) => {
    await expectSqlState(
      insertEnvironment({
        applicationId: await insertApplication(),
        serverId: randomUUID(),
        memoryMb,
      }),
      SQLSTATE.checkViolation,
    );
  });

  it.each([
    '/var/www/other/app',
    '/var/www/idp/ab',
    '/var/www/idp/App',
    '/var/www/idp/app/../../etc',
    '/var/www/idp/app/',
  ])('rejects deploy path %j', async (deployPath) => {
    await expectSqlState(
      insertEnvironment({
        applicationId: await insertApplication(),
        serverId: randomUUID(),
        deployPath,
      }),
      SQLSTATE.checkViolation,
    );
  });

  it.each(['12345678901', '1234567890123', '12345678901a'])(
    'rejects AWS account ID %j',
    async (accountId) => {
      await expectSqlState(insertAccount(accountId), SQLSTATE.checkViolation);
    },
  );

  it('rejects an unknown server placement', async () => {
    const accountId = await insertAccount();
    await expectSqlState(
      sql.query(
        `INSERT INTO inventory.servers (aws_account_id, name, placement, instance_type)
         VALUES ($1, 'web-1', 'elastic_ip', 't3.micro')`,
        [accountId],
      ),
      SQLSTATE.checkViolation,
    );
  });
});

describe('foreign keys', () => {
  it('rejects an environment for an unknown application', async () => {
    await expectSqlState(
      insertEnvironment({ applicationId: randomUUID(), serverId: randomUUID() }),
      SQLSTATE.foreignKeyViolation,
    );
  });

  it('does not delete an AWS account that still has servers', async () => {
    const accountId = await insertAccount();
    await sql.query(
      `INSERT INTO inventory.servers (aws_account_id, name, placement, instance_type)
       VALUES ($1, 'web-1', 'private_alb', 't3.micro')`,
      [accountId],
    );

    // onDelete: Restrict → ON DELETE RESTRICT, which Postgres reports as 23001.
    await expectSqlState(
      sql.query('DELETE FROM inventory.aws_accounts WHERE id = $1', [accountId]),
      SQLSTATE.restrictViolation,
    );
  });
});

describe('identity: users and sessions', () => {
  let githubId = 5_000_000;

  async function insertUser(): Promise<{ id: string; role: string }> {
    const { rows } = await sql.query<{ id: string; role: string }>(
      'INSERT INTO identity.users (github_id, github_login) VALUES ($1, $2) RETURNING id, role',
      [++githubId, unique('user')],
    );
    const row = rows[0];
    if (!row) throw new Error('insert returned no row');
    return row;
  }

  function insertSession(
    userId: string,
    tokenHash = Buffer.alloc(32, ++counter % 256),
    expiresAt = "now() + interval '8 hours'",
  ): Promise<pg.QueryResult> {
    return sql.query(
      `INSERT INTO identity.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, ${expiresAt})`,
      [tokenHash, userId],
    );
  }

  it('gives new users the least privilege (viewer)', async () => {
    expect((await insertUser()).role).toBe('viewer');
  });

  it('rejects an unknown role', async () => {
    const user = await insertUser();
    await expectSqlState(
      sql.query(`UPDATE identity.users SET role = 'root' WHERE id = $1`, [user.id]),
      SQLSTATE.checkViolation,
    );
  });

  it('accepts a session with a 32-byte token hash', async () => {
    await expect(insertSession((await insertUser()).id)).resolves.toBeDefined();
  });

  it.each([0, 16, 33])('rejects a token hash of %i bytes', async (bytes) => {
    await expectSqlState(
      insertSession((await insertUser()).id, Buffer.alloc(bytes, 1)),
      SQLSTATE.checkViolation,
    );
  });

  it('rejects a session that expires before it starts', async () => {
    await expectSqlState(
      insertSession((await insertUser()).id, undefined, "now() - interval '1 second'"),
      SQLSTATE.checkViolation,
    );
  });

  it('rejects a duplicate token hash', async () => {
    const user = await insertUser();
    const hash = Buffer.alloc(32, 0xab);
    await insertSession(user.id, hash);
    await expectSqlState(insertSession(user.id, hash), SQLSTATE.uniqueViolation);
  });

  it('rejects a session for an unknown user', async () => {
    await expectSqlState(insertSession(randomUUID()), SQLSTATE.foreignKeyViolation);
  });

  it("deletes a user's sessions with the user", async () => {
    const user = await insertUser();
    await insertSession(user.id);
    await sql.query('DELETE FROM identity.users WHERE id = $1', [user.id]);
    const { rows } = await sql.query('SELECT 1 FROM identity.sessions WHERE user_id = $1', [
      user.id,
    ]);
    expect(rows).toHaveLength(0);
  });
});

describe('audit.events is append-only', () => {
  let eventId = '';

  beforeAll(async () => {
    const event = await prisma.auditEvent.create({
      data: { actorType: 'system', action: 'test.created', data: { ok: true } },
    });
    eventId = event.id;
  });

  it('accepts inserts', async () => {
    const { rows } = await sql.query('SELECT 1 FROM audit.events WHERE id = $1', [eventId]);
    expect(rows).toHaveLength(1);
  });

  it('rejects UPDATE', async () => {
    await expectSqlState(
      sql.query(`UPDATE audit.events SET action = 'test.changed' WHERE id = $1`, [eventId]),
      SQLSTATE.restrictViolation,
    );
  });

  it('rejects DELETE', async () => {
    await expectSqlState(
      sql.query('DELETE FROM audit.events WHERE id = $1', [eventId]),
      SQLSTATE.restrictViolation,
    );
  });

  it('rejects TRUNCATE', async () => {
    await expectSqlState(sql.query('TRUNCATE audit.events'), SQLSTATE.restrictViolation);
  });

  it('rejects a malformed action name', async () => {
    await expectSqlState(
      sql.query(`INSERT INTO audit.events (actor_type, action) VALUES ('system', 'Created')`),
      SQLSTATE.checkViolation,
    );
  });
});

describe('migrations', () => {
  it('match schema.prisma exactly (what `pnpm db:check` checks)', () => {
    const packageDir = fileURLToPath(new URL('..', import.meta.url));
    // Exits 0 when the database matches the schema, 2 when it differs.
    expect(() =>
      execFileSync(
        `${packageDir}/node_modules/.bin/prisma`,
        [
          'migrate',
          'diff',
          '--from-config-datasource',
          '--to-schema',
          'prisma/schema.prisma',
          '--exit-code',
        ],
        { cwd: packageDir, env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' },
      ),
    ).not.toThrow();
  });
});

describe('events.outbox', () => {
  const aggregateId = randomUUID();

  it('defaults: unpublished, no attempts, available now', async () => {
    const { rows } = await sql.query<{ published_at: Date | null; attempts: number; ok: boolean }>(
      `INSERT INTO events.outbox (aggregate_type, aggregate_id, event_type, payload)
       VALUES ('system', $1, 'system.ping', '{"message":"x"}')
       RETURNING published_at, attempts, available_at <= now() AS ok`,
      [aggregateId],
    );
    expect(rows[0]).toEqual({ published_at: null, attempts: 0, ok: true });
  });

  it.each(['Created', 'created', 'a..b', 'a.B'])('rejects event type %j', async (type) => {
    await expectSqlState(
      sql.query(
        `INSERT INTO events.outbox (aggregate_type, aggregate_id, event_type, payload)
         VALUES ('system', $1, $2, '{}')`,
        [aggregateId, type],
      ),
      SQLSTATE.checkViolation,
    );
  });

  it('rejects negative attempts', async () => {
    await expectSqlState(
      sql.query(
        `INSERT INTO events.outbox (aggregate_type, aggregate_id, event_type, payload, attempts)
         VALUES ('system', $1, 'system.ping', '{}', -1)`,
        [aggregateId],
      ),
      SQLSTATE.checkViolation,
    );
  });
});
