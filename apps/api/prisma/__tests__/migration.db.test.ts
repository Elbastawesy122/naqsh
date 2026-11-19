// F1 acceptance tests on a real PostgreSQL 18 database (spec §23.5 F1):
// the migration applies to a clean database; the app role cannot UPDATE or DELETE audit_logs;
// one active cycle per request; no constraint stops one person from deciding several steps;
// plus the CHECK constraints, triggers and grants of migration 0001.
import pg from 'pg';

import { createFactories, createPrismaClient, type Factories } from '../factories/index.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestDatabase, expectSqlError, prisma, type TestDatabase } from './harness.js';

const PERMISSION_DENIED = '42501';
const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';
const NOT_NULL_VIOLATION = '23502';
const FK_VIOLATION = '23503';
const NUMERIC_OVERFLOW = '22003';
const HASH = 'a'.repeat(64);

let database: TestDatabase;
let sql: pg.Client;
let db: PrismaClient;
let make: Factories;

/** Runs `work` as the application role inside a transaction that is always rolled back. */
const asApp = async (work: (client: pg.Client) => Promise<unknown>) => {
  await sql.query('BEGIN');
  try {
    await sql.query('SET LOCAL ROLE naqsh_app');
    await work(sql);
  } finally {
    await sql.query('ROLLBACK');
  }
};

const insertAudit = (client: pg.Client) =>
  client.query(
    `INSERT INTO audit_logs (actor_type, action, entity_type, correlation_id, hash)
     VALUES ('SYSTEM', 'test.event', 'test', 'cor_test', $1) RETURNING seq`,
    [HASH],
  );

/** A request with its parties: requester, PM, project, department and an ACTIVE supplier. */
const arrangeRequest = async () => {
  const admin = await make.user({ roles: ['ADMIN'] });
  const pm = await make.user({ roles: ['PROJECT_MANAGER'] });
  const requester = await make.user({ roles: ['REQUESTER'] });
  const project = await make.project({ primaryPmId: pm.id, memberIds: [requester.id] });
  const department = await make.department();
  const supplier = await make.supplier({ createdById: admin.id });
  const request = await make.purchaseRequest({
    requesterId: requester.id,
    projectId: project.id,
    departmentId: department.id,
    supplierId: supplier.id,
    status: 'PENDING_APPROVAL',
  });
  return { admin, pm, requester, project, department, supplier, request };
};

beforeAll(async () => {
  database = await createTestDatabase();
  const deploy = prisma(['migrate', 'deploy'], database.url);
  if (deploy.status !== 0) throw new Error(`prisma migrate deploy failed:\n${deploy.output}`);
  sql = new pg.Client({ connectionString: database.url });
  await sql.connect();
  db = createPrismaClient(database.url);
  make = createFactories(db);
});

afterAll(async () => {
  await db.$disconnect();
  await sql.end();
  await database.drop();
});

describe('migrations on a clean database', () => {
  it('are recorded as applied in order, and re-running deploy applies nothing', async () => {
    const { rows } = await sql.query<{ migration_name: string; finished: boolean }>(
      'SELECT migration_name, finished_at IS NOT NULL AS finished FROM _prisma_migrations ORDER BY migration_name',
    );
    expect(rows).toEqual([
      { migration_name: '0001_init', finished: true },
      { migration_name: '0002_restrict_app_delete', finished: true },
      { migration_name: '0003_auth_totp_replay', finished: true },
      { migration_name: '0004_pg_trgm', finished: true },
      { migration_name: '0005_outbox_retry_since', finished: true },
      { migration_name: '0006_ai_support', finished: true },
      { migration_name: '0007_approvals_governance', finished: true },
      { migration_name: '0008_policy_v2_1_joint_executive', finished: true },
    ]);
    const again = prisma(['migrate', 'deploy'], database.url);
    expect(again.status).toBe(0);
    expect(again.output).toMatch(/No pending migrations/i);
  });

  it('matches the Prisma schema exactly (no drift)', () => {
    const diff = prisma(
      [
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema',
        '--exit-code',
      ],
      database.url,
    );
    expect(diff.output).not.toMatch(/error/i);
    expect(diff.status).toBe(0);
  });

  it('creates every §15.2 table, including the AI1 tables (0006)', async () => {
    const { rows } = await sql.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1",
    );
    expect(rows.map((r) => r.tablename)).toEqual(
      [
        'admin_requests',
        'ai_runs',
        'ai_settings',
        'ai_suggestions',
        'app_settings',
        'approval_cycles',
        'approval_steps',
        'attachments',
        'audit_logs',
        'auth_events',
        'delegation_projects',
        'delegations',
        'departments',
        'import_batches',
        'integration_clients',
        'legacy_purchase_requests',
        'legacy_review_notes',
        'notification_deliveries',
        'notifications',
        'one_time_tokens',
        'outbox_events',
        'project_members',
        'projects',
        'purchase_request_items',
        'purchase_requests',
        'retention_reviews',
        'review_flags',
        'sessions',
        'suppliers',
        'user_roles',
        'users',
        'workflow_failures',
      ].sort(),
    );
  });
});

describe('database roles and audit_logs protection (§11.3, T-06)', () => {
  it('naqsh_app is a NOLOGIN, non-superuser group role', async () => {
    const { rows } = await sql.query(
      "SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = 'naqsh_app'",
    );
    expect(rows).toEqual([
      {
        rolcanlogin: false,
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolbypassrls: false,
      },
    ]);
  });

  it('the app role can INSERT and SELECT audit_logs', async () => {
    await asApp(async (client) => {
      const inserted = await insertAudit(client);
      expect(inserted.rowCount).toBe(1);
      const read = await client.query('SELECT count(*)::int AS n FROM audit_logs');
      expect(read.rows[0]).toEqual({ n: 1 });
    });
  });

  it.each([
    ['UPDATE', "UPDATE audit_logs SET action = 'tampered'"],
    ['DELETE', 'DELETE FROM audit_logs'],
    ['TRUNCATE', 'TRUNCATE audit_logs'],
  ])('the app role cannot %s audit_logs (no privilege)', async (_op, statement) => {
    await asApp(async (client) => {
      await insertAudit(client);
      await expectSqlError(() => client.query(statement), PERMISSION_DENIED, /permission denied/);
    });
  });

  it.each([
    ['UPDATE', "UPDATE audit_logs SET action = 'tampered'"],
    ['DELETE', 'DELETE FROM audit_logs'],
    ['TRUNCATE', 'TRUNCATE audit_logs'],
  ])('even the table owner cannot %s audit_logs (trigger)', async (_op, statement) => {
    await sql.query('BEGIN');
    try {
      await insertAudit(sql);
      await expectSqlError(() => sql.query(statement), PERMISSION_DENIED, /append-only/);
    } finally {
      await sql.query('ROLLBACK');
    }
  });

  it('the app role has normal read/write access to business tables', async () => {
    await asApp(async (client) => {
      await client.query("INSERT INTO departments (name) VALUES ('Procurement')");
      const updated = await client.query(
        "UPDATE departments SET is_active = false WHERE name = 'Procurement'",
      );
      expect(updated.rowCount).toBe(1);
      const { rows } = await client.query<{ n: string }>(
        "SELECT nextval('purchase_request_no_seq') AS n",
      );
      expect(Number(rows[0]?.n)).toBeGreaterThan(0);
    });
  });

  const historical = ['import_batches', 'legacy_purchase_requests', 'legacy_review_notes'];
  it.each(
    historical.flatMap((table) => [
      [table, 'UPDATE', `UPDATE ${table} SET id = id`],
      [table, 'DELETE', `DELETE FROM ${table}`],
    ]),
  )('historical table %s refuses %s by the app role (§20.1)', async (table, _op, statement) => {
    await asApp(async (client) => {
      await client.query(`SELECT count(*) FROM ${table}`);
      await expectSqlError(() => client.query(statement), PERMISSION_DENIED);
    });
  });

  it('the app role cannot read Prisma bookkeeping', async () => {
    await asApp(async (client) => {
      await expectSqlError(
        () => client.query('SELECT * FROM _prisma_migrations'),
        PERMISSION_DENIED,
      );
    });
  });
});

describe('approval constraints (§15.2, §15.3)', () => {
  it('allows only one ACTIVE cycle per request', async () => {
    const { request } = await arrangeRequest();
    await make.approvalCycle({ requestId: request.id, chain: ['PM'] });
    await expectSqlError(
      () =>
        sql.query(
          `INSERT INTO approval_cycles (request_id, cycle_no, policy_code, policy_version, amount_snapshot, request_version, request_snapshot)
           VALUES ($1, 2, 'FIN-POL-007', '2.0', 0, 1, '{}')`,
          [request.id],
        ),
      UNIQUE_VIOLATION,
      /approval_cycles_one_active_per_request/,
    );
  });

  it('allows a new cycle once the previous one is closed (resubmission)', async () => {
    const { request } = await arrangeRequest();
    const first = await make.approvalCycle({ requestId: request.id, chain: ['PM'] });
    await sql.query(
      "UPDATE approval_cycles SET status = 'REJECTED', closed_at = now() WHERE id = $1",
      [first.id],
    );
    const second = await make.approvalCycle({ requestId: request.id, chain: ['PM'], cycleNo: 2 });
    expect(second.cycleNo).toBe(2);
  });

  it('lets the same person decide several steps (D-21)', async () => {
    const { request } = await arrangeRequest();
    const finance = await make.user({ roles: ['FINANCE_MANAGER', 'CEO'] });
    const cycle = await make.approvalCycle({ requestId: request.id, chain: ['FINANCE', 'CEO'] });
    const [step1, step2] = cycle.steps;
    await sql.query(
      "UPDATE approval_steps SET status = 'APPROVED', decision = 'APPROVED', decided_by = $1, decided_at = now() WHERE id = $2",
      [finance.id, step1?.id],
    );
    await sql.query(
      "UPDATE approval_steps SET status = 'APPROVED', decision = 'APPROVED', decided_by = $1, decided_at = now() WHERE id = $2",
      [finance.id, step2?.id],
    );
    const { rows } = await sql.query(
      'SELECT count(DISTINCT decided_by)::int AS people, count(*)::int AS steps FROM approval_steps WHERE cycle_id = $1',
      [cycle.id],
    );
    expect(rows[0]).toEqual({ people: 1, steps: 2 });
  });

  it('a step is decided once: unique (cycle_id, step_order)', async () => {
    const { request } = await arrangeRequest();
    const cycle = await make.approvalCycle({ requestId: request.id, chain: ['PM'] });
    await expectSqlError(
      () =>
        sql.query(
          "INSERT INTO approval_steps (cycle_id, step_order, stage, required_authority) VALUES ($1, 1, 1, 'FINANCE')",
          [cycle.id],
        ),
      UNIQUE_VIOLATION,
    );
  });

  it('policy v2.1: an authority appears at most once per cycle (OD-1 add-only guard)', async () => {
    const { request } = await arrangeRequest();
    const cycle = await make.approvalCycle({ requestId: request.id, chain: ['PM'] });
    await expectSqlError(
      () =>
        sql.query(
          "INSERT INTO approval_steps (cycle_id, step_order, stage, required_authority) VALUES ($1, 2, 2, 'PM')",
          [cycle.id],
        ),
      UNIQUE_VIOLATION,
    );
  });

  it('a rejection requires a comment (D-05)', async () => {
    const { request, pm } = await arrangeRequest();
    const cycle = await make.approvalCycle({ requestId: request.id, chain: ['PM'] });
    await expectSqlError(
      () =>
        sql.query(
          "UPDATE approval_steps SET status = 'REJECTED', decision = 'REJECTED', decided_by = $1, decided_at = now(), comment = '  ' WHERE id = $2",
          [pm.id, cycle.steps[0]?.id],
        ),
      CHECK_VIOLATION,
      /approval_steps_rejection_comment_chk/,
    );
  });
});

describe('purchase request constraints (§6.2, §15.2)', () => {
  it('project and department never change (D-08, D-09)', async () => {
    const { request } = await arrangeRequest();
    const other = await make.project();
    const otherDepartment = await make.department();
    await expectSqlError(
      () =>
        sql.query('UPDATE purchase_requests SET project_id = $1 WHERE id = $2', [
          other.id,
          request.id,
        ]),
      CHECK_VIOLATION,
      /immutable/,
    );
    await expectSqlError(
      () =>
        sql.query('UPDATE purchase_requests SET department_id = $1 WHERE id = $2', [
          otherDepartment.id,
          request.id,
        ]),
      CHECK_VIOLATION,
      /immutable/,
    );
    const ok = await sql.query("UPDATE purchase_requests SET title = 'Renamed' WHERE id = $1", [
      request.id,
    ]);
    expect(ok.rowCount).toBe(1);
  });

  it.each([
    ["request_no = 'PR-0044'", /request_no_format/],
    ["requested_priority = 'URGENT', urgency_reason = NULL", /urgency_reason/],
    ['budget_exceeded = true, budget_reason = NULL', /budget_reason/],
    ["quote_exception = 'SOLE_SOURCE', quote_exception_reason = ''", /quote_exception_reason/],
    ["status = 'CANCELLED', cancel_reason = NULL", /cancellation/],
    ['total_amount = -1', /total_amount/],
  ])('rejects %s', async (assignment, constraint) => {
    const { request } = await arrangeRequest();
    await expectSqlError(
      () => sql.query(`UPDATE purchase_requests SET ${assignment} WHERE id = $1`, [request.id]),
      CHECK_VIOLATION,
      constraint,
    );
  });

  it('amounts are numeric(14,2): more than 12 integer digits overflow', async () => {
    const { request } = await arrangeRequest();
    await expectSqlError(
      () =>
        sql.query("UPDATE purchase_requests SET total_amount = '1000000000000.00' WHERE id = $1", [
          request.id,
        ]),
      NUMERIC_OVERFLOW,
    );
    const { rows } = await sql.query(
      "UPDATE purchase_requests SET total_amount = '49999.994' WHERE id = $1 RETURNING total_amount::text AS t",
      [request.id],
    );
    expect(rows[0]).toEqual({ t: '49999.99' });
  });

  it('items need a positive quantity', async () => {
    const { request } = await arrangeRequest();
    await expectSqlError(
      () =>
        sql.query('UPDATE purchase_request_items SET quantity = 0 WHERE request_id = $1', [
          request.id,
        ]),
      CHECK_VIOLATION,
      /quantity/,
    );
  });
});

describe('attachment and delegation constraints (§7.5, §10, §15.2)', () => {
  it('an attachment has exactly one owner and at most 5 MB', async () => {
    const { request, requester } = await arrangeRequest();
    const attachment = await make.requestAttachment({
      requestId: request.id,
      uploadedById: requester.id,
    });
    await expectSqlError(
      () => sql.query('UPDATE attachments SET request_id = NULL WHERE id = $1', [attachment.id]),
      CHECK_VIOLATION,
      /single_owner/,
    );
    await expectSqlError(
      () => sql.query('UPDATE attachments SET size_bytes = 5242881 WHERE id = $1', [attachment.id]),
      CHECK_VIOLATION,
      /attachments_size_chk/,
    );
  });

  it('a delegation is created with its signed document in one transaction', async () => {
    const finance = await make.user({ roles: ['FINANCE_MANAGER'] });
    const delegate = await make.user({ roles: ['REQUESTER'] });
    const senior = await make.user({ roles: ['SENIOR_MANAGEMENT'] });
    const delegation = await make.delegation({
      delegatorId: finance.id,
      delegateId: delegate.id,
      approvedById: senior.id,
    });
    expect(delegation.status).toBe('APPROVED');
    const doc = await db.attachment.findUniqueOrThrow({
      where: { id: delegation.documentAttachmentId },
    });
    expect(doc.category).toBe('DELEGATION_DOC');
    expect(doc.delegationId).toBe(delegation.id);
  });

  it('a delegation without its document is refused', async () => {
    const a = await make.user({ roles: ['FINANCE_MANAGER'] });
    const b = await make.user();
    const insert = (documentId: string | null) =>
      sql.query(
        `INSERT INTO delegations (delegator_id, delegate_id, authority, starts_at, ends_at, requested_by, document_attachment_id)
         VALUES ($1, $2, 'FINANCE', now(), now() + interval '1 day', $1, $3)`,
        [a.id, b.id, documentId],
      );
    await expectSqlError(() => insert(null), NOT_NULL_VIOLATION);
    // The FK is deferred: a document id that never appears fails at commit.
    await sql.query('BEGIN');
    await insert('0193a5b2-7c4d-7e8f-9a0b-1c2d3e4f5a6b');
    await expectSqlError(() => sql.query('COMMIT'), FK_VIOLATION);
  });

  it.each([
    ['delegator = delegate', 'delegate_id = delegator_id', /distinct_parties/],
    ['end before start', 'ends_at = starts_at', /delegations_period_chk/],
    [
      'approved by the delegate',
      "status = 'APPROVED', approved_by = delegate_id, approved_at = now()",
      /approver_not_delegate/,
    ],
  ])('rejects a delegation where %s', async (_case, assignment, constraint) => {
    const finance = await make.user({ roles: ['FINANCE_MANAGER'] });
    const delegate = await make.user();
    const delegation = await make.delegation({ delegatorId: finance.id, delegateId: delegate.id });
    await expectSqlError(
      () => sql.query(`UPDATE delegations SET ${assignment} WHERE id = $1`, [delegation.id]),
      CHECK_VIOLATION,
      constraint,
    );
  });

  it('an admin request is never decided by its requester or beneficiary (D-36)', async () => {
    const admin = await make.user({ roles: ['ADMIN'] });
    const beneficiary = await make.user({ roles: ['SENIOR_MANAGEMENT'] });
    const { rows } = await sql.query<{ id: string }>(
      `INSERT INTO admin_requests (type, payload, requested_by, beneficiary_user_id)
       VALUES ('ROLE_GRANT', '{"role":"FINANCE_MANAGER"}', $1, $2) RETURNING id`,
      [admin.id, beneficiary.id],
    );
    const decide = (by: string) =>
      sql.query(
        "UPDATE admin_requests SET status = 'APPROVED', decided_by = $1, decided_at = now() WHERE id = $2",
        [by, rows[0]?.id],
      );
    await expectSqlError(() => decide(admin.id), CHECK_VIOLATION, /decider_not_requester/);
    await expectSqlError(() => decide(beneficiary.id), CHECK_VIOLATION, /decider_not_beneficiary/);
  });
});
