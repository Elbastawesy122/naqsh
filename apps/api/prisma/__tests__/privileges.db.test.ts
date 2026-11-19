// Migration 0002 (finding A of the F1 review): the app role cannot DELETE records the spec keeps
// forever; purchase request items are deletable only while their request is editable.
// Checks real PostgreSQL privileges (has_table_privilege) and real DELETE statements on
// synthetic rows, on a clean database and on one where 0001 was applied before 0002.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import pg from 'pg';

import { createFactories, createPrismaClient, type Factories } from '../factories/index.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestDatabase, expectSqlError, prisma, type TestDatabase } from './harness.js';

const PERMISSION_DENIED = '42501';
const CHECK_VIOLATION = '23514';

const PROTECTED = [
  'admin_requests',
  'approval_cycles',
  'approval_steps',
  'attachments',
  'delegation_projects',
  'delegations',
  'projects',
  'purchase_requests',
  'review_flags',
  'suppliers',
  'users',
];
const NO_DELETE_SINCE_0001 = [
  'audit_logs',
  'import_batches',
  'legacy_purchase_requests',
  'legacy_review_notes',
];
/** AI1 (0006): run records and suggestions are kept; settings rows are seeded, never removed. */
const NO_DELETE_SINCE_0006 = ['ai_runs', 'ai_settings', 'ai_suggestions'];

const privilege = async (client: pg.Client, table: string, kind: string) => {
  const { rows } = await client.query<{ ok: boolean }>(
    'SELECT has_table_privilege($1, $2, $3) AS ok',
    ['naqsh_app', `public.${table}`, kind],
  );
  return rows[0]?.ok;
};

const deploy = (url: string) => prisma(['migrate', 'deploy'], url);
const noDrift = (url: string) =>
  prisma(
    ['migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema', '--exit-code'],
    url,
  );

describe('clean database: DELETE privileges of the app role', () => {
  let database: TestDatabase;
  let sql: pg.Client;
  let db: PrismaClient;
  let make: Factories;
  const ids: Record<string, string | undefined> = {};
  let pendingRequestId: string;
  let draftRequestId: string;

  /** Runs `work` as naqsh_app inside a transaction that is always rolled back. */
  const asApp = async (work: (client: pg.Client) => Promise<unknown>) => {
    await sql.query('BEGIN');
    try {
      await sql.query('SET LOCAL ROLE naqsh_app');
      await work(sql);
    } finally {
      await sql.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    database = await createTestDatabase();
    const result = deploy(database.url);
    if (result.status !== 0) throw new Error(`prisma migrate deploy failed:\n${result.output}`);
    sql = new pg.Client({ connectionString: database.url });
    await sql.connect();
    db = createPrismaClient(database.url);
    make = createFactories(db);

    // One synthetic row in every protected table.
    const admin = await make.user({ roles: ['ADMIN'] });
    const pm = await make.user({ roles: ['PROJECT_MANAGER'] });
    const requester = await make.user({ roles: ['REQUESTER'] });
    const senior = await make.user({ roles: ['SENIOR_MANAGEMENT'] });
    const project = await make.project({ primaryPmId: pm.id, memberIds: [requester.id] });
    const department = await make.department();
    const supplier = await make.supplier({ createdById: admin.id });
    const base = {
      requesterId: requester.id,
      projectId: project.id,
      departmentId: department.id,
      supplierId: supplier.id,
    };
    const pending = await make.purchaseRequest({ ...base, status: 'PENDING_APPROVAL' });
    const draft = await make.purchaseRequest(base);
    const cycle = await make.approvalCycle({ requestId: pending.id, chain: ['PM'] });
    const attachment = await make.requestAttachment({
      requestId: pending.id,
      uploadedById: requester.id,
    });
    const delegation = await make.delegation({
      delegatorId: pm.id,
      delegateId: requester.id,
      approvedById: senior.id,
      authority: 'PM',
      projectIds: [project.id],
    });
    const adminRequest = await sql.query<{ id: string }>(
      `INSERT INTO admin_requests (type, payload, requested_by, beneficiary_user_id)
       VALUES ('ROLE_GRANT', '{"role":"AUDITOR"}', $1, $2) RETURNING id`,
      [admin.id, senior.id],
    );
    const flag = await sql.query<{ id: string }>(
      `INSERT INTO review_flags (type, request_id, related_request_id, indicators, score)
       VALUES ('POSSIBLE_DUPLICATE', $1, $2, '{}', 'HIGH') RETURNING id`,
      [pending.id, draft.id],
    );
    pendingRequestId = pending.id;
    draftRequestId = draft.id;
    Object.assign(ids, {
      users: requester.id,
      projects: project.id,
      suppliers: supplier.id,
      purchase_requests: draft.id,
      approval_cycles: cycle.id,
      approval_steps: cycle.steps[0]?.id,
      attachments: attachment.id,
      delegations: delegation.id,
      delegation_projects: delegation.projects[0]?.id,
      admin_requests: adminRequest.rows[0]?.id,
      review_flags: flag.rows[0]?.id,
    });
  });

  afterAll(async () => {
    await db.$disconnect();
    await sql.end();
    await database.drop();
  });

  it('applies 0001, 0002 and later migrations in order with no drift from the Prisma schema', async () => {
    const { rows } = await sql.query<{ migration_name: string }>(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY 1',
    );
    expect(rows.map((r) => r.migration_name)).toEqual([
      '0001_init',
      '0002_restrict_app_delete',
      '0003_auth_totp_replay',
      '0004_pg_trgm',
      '0005_outbox_retry_since',
      '0006_ai_support',
      '0007_approvals_governance',
      '0008_policy_v2_1_joint_executive',
    ]);
    expect(noDrift(database.url).status).toBe(0);
  });

  it('exactly the protected, audit and historical tables lack DELETE (actual privileges)', async () => {
    // By table oid, so the privilege check never resolves names outside the public schema.
    const { rows } = await sql.query<{ tablename: string }>(
      `SELECT c.relname AS tablename
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
         AND NOT has_table_privilege('naqsh_app', c.oid, 'DELETE')
       ORDER BY 1`,
    );
    expect(rows.map((r) => r.tablename)).toEqual(
      [...PROTECTED, ...NO_DELETE_SINCE_0001, ...NO_DELETE_SINCE_0006].sort(),
    );
  });

  it.each(PROTECTED)('%s keeps SELECT, INSERT and UPDATE for the app role', async (table) => {
    for (const kind of ['SELECT', 'INSERT', 'UPDATE']) {
      expect(await privilege(sql, table, kind)).toBe(true);
    }
  });

  it('grants nothing new: no TRUNCATE, REFERENCES or TRIGGER anywhere', async () => {
    const { rows } = await sql.query(
      `SELECT c.relname
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND (has_table_privilege('naqsh_app', c.oid, 'TRUNCATE')
           OR has_table_privilege('naqsh_app', c.oid, 'REFERENCES')
           OR has_table_privilege('naqsh_app', c.oid, 'TRIGGER'))`,
    );
    expect(rows).toEqual([]);
  });

  it.each(PROTECTED)(
    'the app role is refused DELETE on a real %s row, which stays',
    async (table) => {
      const id = ids[table];
      expect(id).toBeDefined();
      await asApp(async (client) => {
        await expectSqlError(
          () => client.query(`DELETE FROM ${table} WHERE id = $1`, [id]),
          PERMISSION_DENIED,
          /permission denied/,
        );
      });
      const { rows } = await sql.query(`SELECT count(*)::int AS n FROM ${table} WHERE id = $1`, [
        id,
      ]);
      expect(rows[0]).toEqual({ n: 1 });
    },
  );

  it('permitted app operations still work (INSERT, UPDATE, lifecycle DELETEs)', async () => {
    await asApp(async (client) => {
      await client.query("INSERT INTO departments (name) VALUES ('Synthetic department')");
      const supplier = await client.query(
        `UPDATE suppliers SET contact = '{"person":"Synthetic"}' WHERE id = $1`,
        [ids['suppliers']],
      );
      expect(supplier.rowCount).toBe(1);
      const request = await client.query(
        "UPDATE purchase_requests SET title = 'Edited draft' WHERE id = $1",
        [draftRequestId],
      );
      expect(request.rowCount).toBe(1);
      const member = await client.query('DELETE FROM project_members WHERE project_id = $1', [
        ids['projects'],
      ]);
      expect(member.rowCount).toBe(1);
      const role = await client.query('DELETE FROM user_roles WHERE user_id = $1', [ids['users']]);
      expect(role.rowCount).toBe(1);
    });
  });

  it('the app role can delete items of a DRAFT request (editing, §6.2)', async () => {
    await asApp(async (client) => {
      const result = await client.query(
        'DELETE FROM purchase_request_items WHERE request_id = $1',
        [draftRequestId],
      );
      expect(result.rowCount).toBe(1);
    });
  });

  it('items of a submitted request cannot be deleted, by the app role or the owner', async () => {
    await asApp(async (client) => {
      await expectSqlError(
        () =>
          client.query('DELETE FROM purchase_request_items WHERE request_id = $1', [
            pendingRequestId,
          ]),
        CHECK_VIOLATION,
        /DRAFT or REJECTED/,
      );
    });
    await expectSqlError(
      () =>
        sql.query('DELETE FROM purchase_request_items WHERE request_id = $1', [pendingRequestId]),
      CHECK_VIOLATION,
      /DRAFT or REJECTED/,
    );
  });

  it('the table owner (the migration role) keeps its DELETE privilege', async () => {
    const owner = await make.user({ roles: ['ADMIN'] });
    const spare = await make.supplier({ createdById: owner.id });
    const { rows } = await sql.query<{ owner: string; me: string }>(
      "SELECT tableowner AS owner, current_user AS me FROM pg_tables WHERE schemaname = 'public' AND tablename = 'suppliers'",
    );
    expect(rows[0]?.owner).toBe(rows[0]?.me);
    await sql.query('BEGIN');
    try {
      const result = await sql.query('DELETE FROM suppliers WHERE id = $1', [spare.id]);
      expect(result.rowCount).toBe(1);
    } finally {
      await sql.query('ROLLBACK');
    }
  });
});

describe('existing database: 0002 applied after 0001', () => {
  let database: TestDatabase;
  let client: pg.Client;

  beforeAll(async () => {
    database = await createTestDatabase();
    client = new pg.Client({ connectionString: database.url });
    await client.connect();
    // Reproduce an environment where only 0001 was deployed earlier.
    const first = readFileSync(
      join(process.cwd(), 'prisma', 'migrations', '0001_init', 'migration.sql'),
      'utf8',
    );
    await client.query(first);
    const resolve = prisma(['migrate', 'resolve', '--applied', '0001_init'], database.url);
    if (resolve.status !== 0) throw new Error(`prisma migrate resolve failed:\n${resolve.output}`);
  });

  afterAll(async () => {
    await client.end();
    await database.drop();
  });

  it('has DELETE before 0002, and deploy applies 0002 (and later ones) and revokes it', async () => {
    expect(await privilege(client, 'suppliers', 'DELETE')).toBe(true);
    const result = deploy(database.url);
    expect(result.status).toBe(0);
    expect(result.output).toMatch(/0002_restrict_app_delete/);
    const { rows } = await client.query<{ migration_name: string }>(
      'SELECT migration_name FROM _prisma_migrations ORDER BY 1',
    );
    expect(rows.map((r) => r.migration_name)).toEqual([
      '0001_init',
      '0002_restrict_app_delete',
      '0003_auth_totp_replay',
      '0004_pg_trgm',
      '0005_outbox_retry_since',
      '0006_ai_support',
      '0007_approvals_governance',
      '0008_policy_v2_1_joint_executive',
    ]);
    for (const table of PROTECTED) expect(await privilege(client, table, 'DELETE')).toBe(false);
    expect(await privilege(client, 'purchase_request_items', 'DELETE')).toBe(true);
    expect(noDrift(database.url).status).toBe(0);
  });
});
