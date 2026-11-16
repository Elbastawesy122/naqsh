// F2 core services against a real PostgreSQL 18 database (§21.1): audit hash chain (including
// concurrency and tampering), outbox atomicity, scheduler locking, admin requests, settings
// fallback and the database-role guard. The app role (naqsh_app member) does all the writing.
import { parseEvent } from '@naqsh/contracts';

import { createAdminRequest, decideAdminRequest } from '../admin-requests/admin-requests.js';
import { computeAuditHash, type JsonValue } from '../audit/hash.js';
import { verifyAuditChain } from '../audit/verify.js';
import { AuditIsolationError, writeAudit } from '../audit/writer.js';
import {
  assertApplicationRole,
  createDbClient,
  inspectDatabaseRole,
  Prisma,
  type Tx,
} from '../db/client.js';
import { withTransaction } from '../db/transaction.js';
import { AppError } from '../errors.js';
import { createLogger } from '../logger.js';
import { enqueueEvent, type OutboxEventInput } from '../outbox/writer.js';
import { createScheduler, type Scheduler } from '../scheduler/scheduler.js';
import { getSetting } from '../settings/settings.service.js';
import { createTestSession } from '../testing/test-sessions.js';
import { type CoreTestEnv, setupCoreDatabase } from './support/core-db.js';

let env: CoreTestEnv;

beforeAll(async () => {
  env = await setupCoreDatabase();
});

afterAll(async () => {
  await env.teardown();
});

const audit = (correlationId: string, changes: Record<string, unknown> = {}) =>
  withTransaction(env.db, (tx) =>
    writeAudit(tx, {
      actor: { type: 'SYSTEM' },
      action: 'test.event',
      entityType: 'test',
      entityId: correlationId,
      changes,
      correlationId,
    }),
  );

/** Runs `sql` as the superuser with the append-only trigger disabled (tampering simulation). */
const tamper = async (sql: string, values: unknown[] = []) => {
  await env.admin.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update_delete');
  try {
    await env.admin.query(sql, values);
  } finally {
    await env.admin.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update_delete');
  }
};

describe('database role guard (T-06, §11.3)', () => {
  it('accepts the app login role', async () => {
    const report = await inspectDatabaseRole(env.db);
    expect(report).toMatchObject({ superuser: false, memberOfApp: true, ownedTables: 0 });
    expect(() => {
      assertApplicationRole(report);
    }).not.toThrow();
  });

  it('refuses a superuser / table-owner connection', async () => {
    const privileged = createDbClient(env.database.url);
    try {
      const report = await inspectDatabaseRole(privileged);
      expect(() => {
        assertApplicationRole(report);
      }).toThrow(/Refusing to start.*superuser/);
    } finally {
      await privileged.$disconnect();
    }
  });
});

describe('audit writer and hash chain (§11.3 layer 3)', () => {
  it('chains concurrent writers in seq order', async () => {
    const before = await env.db.auditLog.count();
    await Promise.all(
      Array.from({ length: 25 }, (_, i) => audit(`cor_concurrent_${String(i)}`, { i })),
    );
    expect(await env.db.auditLog.count()).toBe(before + 25);

    const rows = await env.db.auditLog.findMany({ orderBy: { seq: 'asc' } });
    for (let i = 1; i < rows.length; i += 1) expect(rows[i]?.prevHash).toBe(rows[i - 1]?.hash);
    expect(rows[0]?.prevHash).toBeNull();
    expect(await verifyAuditChain(env.db)).toMatchObject({ valid: true, firstInvalidSeq: null });
  });

  it('writes nothing when the transaction rolls back, and the chain stays valid', async () => {
    const before = await env.db.auditLog.count();
    await expect(
      withTransaction(env.db, async (tx) => {
        await writeAudit(tx, {
          actor: { type: 'SYSTEM' },
          action: 'test.rolled_back',
          entityType: 'test',
          correlationId: 'cor_rollback',
        });
        throw new Error('business failure');
      }),
    ).rejects.toThrow('business failure');
    expect(await env.db.auditLog.count()).toBe(before);
    await audit('cor_after_rollback');
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });

  it('records the actor (principal, delegate) by id only', async () => {
    const user = await env.make.user({ roles: ['ADMIN'] });
    const written = await withTransaction(env.db, (tx) =>
      writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: user.id },
        action: 'test.actor',
        entityType: 'test',
        correlationId: 'cor_actor',
      }),
    );
    const row = await env.db.auditLog.findUniqueOrThrow({ where: { seq: written.seq } });
    expect(row).toMatchObject({ actorType: 'PRINCIPAL', actorUserId: user.id, delegationId: null });
  });

  it('verifies a sub-range using the link into it', async () => {
    const rows = await env.db.auditLog.findMany({ orderBy: { seq: 'asc' }, select: { seq: true } });
    const middle = rows[Math.floor(rows.length / 2)]?.seq ?? 1n;
    const result = await verifyAuditChain(env.db, { fromSeq: middle, batchSize: 4 });
    expect(result).toMatchObject({ valid: true, checkedFromSeq: middle.toString() });
  });

  describe('transaction isolation (only READ COMMITTED keeps the chain linear)', () => {
    /** The isolation level PostgreSQL actually reports inside the transaction. */
    const levelOf = async (tx: Tx) =>
      (
        await tx.$queryRaw<{ level: string }[]>`
          SELECT current_setting('transaction_isolation') AS level`
      )[0]?.level;
    const lastEntry = () =>
      env.db.auditLog.findFirst({ orderBy: { seq: 'desc' }, select: { seq: true, hash: true } });

    it('READ COMMITTED: writes the entry with the business change, and the chain verifies', async () => {
      const previous = await lastEntry();
      const name = 'Isolation RC department';
      const written = await withTransaction(
        env.db,
        async (tx) => {
          expect(await levelOf(tx)).toBe('read committed');
          await tx.department.create({ data: { name } });
          return writeAudit(tx, {
            actor: { type: 'SYSTEM' },
            action: 'test.isolation_rc',
            entityType: 'test',
            correlationId: 'cor_isolation_rc',
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
      expect(written.prevHash).toBe(previous?.hash ?? null);
      expect(await env.db.department.count({ where: { name } })).toBe(1);
      expect(await verifyAuditChain(env.db)).toMatchObject({ valid: true, firstInvalidSeq: null });
    });

    it.each([
      ['REPEATABLE READ', Prisma.TransactionIsolationLevel.RepeatableRead, 'repeatable read'],
      ['SERIALIZABLE', Prisma.TransactionIsolationLevel.Serializable, 'serializable'],
    ])(
      '%s: refuses to write, leaves no partial rows, and the chain stays intact',
      async (_name, isolationLevel, reported) => {
        const before = await env.db.auditLog.count();
        const previous = await lastEntry();
        const name = `Isolation ${reported} department`;

        const attempt = withTransaction(
          env.db,
          async (tx) => {
            expect(await levelOf(tx)).toBe(reported); // real PostgreSQL level, not mocked
            await tx.department.create({ data: { name } }); // business write in the same tx
            return writeAudit(tx, {
              actor: { type: 'SYSTEM' },
              action: 'test.isolation_refused',
              entityType: 'test',
              correlationId: `cor_isolation_${reported.replace(' ', '_')}`,
            });
          },
          { isolationLevel },
        );
        await expect(attempt).rejects.toBeInstanceOf(AuditIsolationError);
        await expect(attempt).rejects.toMatchObject({ isolationLevel: reported });

        // Nothing from the refused transaction survives: no audit row, no business row.
        expect(await env.db.auditLog.count()).toBe(before);
        expect(await lastEntry()).toEqual(previous);
        expect(await env.db.department.count({ where: { name } })).toBe(0);
        expect(await verifyAuditChain(env.db)).toMatchObject({
          valid: true,
          firstInvalidSeq: null,
        });

        // The next READ COMMITTED write links to the same predecessor: the chain is not forked.
        const next = await audit(`cor_after_${reported.replace(' ', '_')}`);
        expect(next.prevHash).toBe(previous?.hash ?? null);
        expect((await verifyAuditChain(env.db)).valid).toBe(true);
      },
    );
  });

  it('detects an edited entry', async () => {
    const target = await audit('cor_tamper_edit', { amount: '100.00' });
    await audit('cor_tamper_edit_next');
    await tamper(`UPDATE audit_logs SET changes = '{"amount":"1.00"}' WHERE seq = $1`, [
      target.seq.toString(),
    ]);
    try {
      expect(await verifyAuditChain(env.db)).toMatchObject({
        valid: false,
        firstInvalidSeq: target.seq.toString(),
      });
    } finally {
      await tamper(`UPDATE audit_logs SET changes = '{"amount":"100.00"}' WHERE seq = $1`, [
        target.seq.toString(),
      ]);
    }
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });

  it('detects an edit whose own hash was recomputed (the next link breaks)', async () => {
    const target = await audit('cor_tamper_rehash', { v: 1 });
    const next = await audit('cor_tamper_rehash_next');
    const original = await env.db.auditLog.findUniqueOrThrow({ where: { seq: target.seq } });
    const forgedHash = computeAuditHash({
      seq: original.seq.toString(),
      occurredAt: original.occurredAt.toISOString(),
      actorUserId: original.actorUserId,
      actorType: original.actorType,
      delegationId: original.delegationId,
      action: 'test.forged',
      entityType: original.entityType,
      entityId: original.entityId,
      changes: original.changes as JsonValue,
      correlationId: original.correlationId,
      prevHash: original.prevHash,
    });
    await tamper(`UPDATE audit_logs SET action = 'test.forged', hash = $2 WHERE seq = $1`, [
      target.seq.toString(),
      forgedHash,
    ]);
    try {
      expect((await verifyAuditChain(env.db)).firstInvalidSeq).toBe(next.seq.toString());
    } finally {
      await tamper(`UPDATE audit_logs SET action = $2, hash = $3 WHERE seq = $1`, [
        target.seq.toString(),
        original.action,
        original.hash,
      ]);
    }
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });

  it('detects a deleted entry in the middle of the chain', async () => {
    const deleted = await audit('cor_tamper_delete');
    const after = await audit('cor_tamper_delete_next');
    await env.admin.query(
      'CREATE TEMP TABLE saved_entry AS SELECT * FROM audit_logs WHERE seq = $1',
      [deleted.seq.toString()],
    );
    await tamper('DELETE FROM audit_logs WHERE seq = $1', [deleted.seq.toString()]);
    try {
      expect(await verifyAuditChain(env.db)).toMatchObject({
        valid: false,
        firstInvalidSeq: after.seq.toString(),
      });
    } finally {
      await env.admin.query('INSERT INTO audit_logs SELECT * FROM saved_entry');
      await env.admin.query('DROP TABLE saved_entry');
    }
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });

  it('detects a deleted first entry', async () => {
    const first = await env.db.auditLog.findFirstOrThrow({ orderBy: { seq: 'asc' } });
    await env.admin.query(
      'CREATE TEMP TABLE saved_first AS SELECT * FROM audit_logs WHERE seq = $1',
      [first.seq.toString()],
    );
    await tamper('DELETE FROM audit_logs WHERE seq = $1', [first.seq.toString()]);
    try {
      expect((await verifyAuditChain(env.db)).valid).toBe(false);
    } finally {
      await env.admin.query('INSERT INTO audit_logs SELECT * FROM saved_first');
      await env.admin.query('DROP TABLE saved_first');
    }
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });
});

describe('outbox writer (D-48, §12.7)', () => {
  const event = (key: string): OutboxEventInput => ({
    type: 'supplier.pending_approval',
    data: { supplier_id: '0196f1a0-0000-7000-8000-0000000000aa', name: 'Test Supplier' },
    recipients: [
      {
        user_id: '0196f1a0-0000-7000-8000-0000000000bb',
        name: 'Finance',
        email: 'finance@example.test',
        role_in_event: 'approver',
      },
    ],
    idempotencyKey: key,
    correlationId: `cor_${key}`,
    links: { primary: 'https://naqsh.example.test/suppliers/0196f1a0-0000-7000-8000-0000000000aa' },
  });

  it('stores a valid, versioned envelope as PENDING when the transaction commits', async () => {
    const result = await withTransaction(env.db, (tx) => enqueueEvent(tx, event('commit-1')));
    expect(result.created).toBe(true);
    const row = await env.db.outboxEvent.findUniqueOrThrow({
      where: { idempotencyKey: 'commit-1' },
    });
    expect(row).toMatchObject({
      eventId: result.eventId,
      eventType: 'supplier.pending_approval',
      eventVersion: 1,
      status: 'PENDING',
      attempts: 0,
      correlationId: 'cor_commit-1',
    });
    expect(parseEvent(row.payload).event_id).toBe(result.eventId);
  });

  it('is rolled back with its transaction, together with the business change and audit entry', async () => {
    const auditBefore = await env.db.auditLog.count();
    await expect(
      withTransaction(env.db, async (tx) => {
        await tx.department.create({ data: { name: 'Rolled back department' } });
        await enqueueEvent(tx, event('rollback-1'));
        await writeAudit(tx, {
          actor: { type: 'SYSTEM' },
          action: 'test.rolled_back',
          entityType: 'test',
          correlationId: 'cor_rollback-1',
        });
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');
    expect(await env.db.outboxEvent.count({ where: { idempotencyKey: 'rollback-1' } })).toBe(0);
    expect(await env.db.department.count({ where: { name: 'Rolled back department' } })).toBe(0);
    expect(await env.db.auditLog.count()).toBe(auditBefore);
  });

  it('stores one event per idempotency key without aborting the transaction', async () => {
    const [first, second] = await withTransaction(env.db, async (tx) => {
      const a = await enqueueEvent(tx, event('dedup-1'));
      const b = await enqueueEvent(tx, event('dedup-1'));
      await tx.department.create({ data: { name: 'After duplicate event' } });
      return [a, b];
    });
    expect(first.created).toBe(true);
    expect(second).toEqual({ eventId: first.eventId, created: false });
    expect(await env.db.outboxEvent.count({ where: { idempotencyKey: 'dedup-1' } })).toBe(1);
    expect(await env.db.department.count({ where: { name: 'After duplicate event' } })).toBe(1);
  });

  it('rejects an event that does not match the catalog, writing nothing', async () => {
    const invalid = { ...event('invalid-1'), data: { supplier_id: 'not-a-uuid' } };
    await expect(withTransaction(env.db, (tx) => enqueueEvent(tx, invalid))).rejects.toThrow();
    expect(await env.db.outboxEvent.count({ where: { idempotencyKey: 'invalid-1' } })).toBe(0);
  });
});

describe('scheduler lock (§16.2 pg_advisory_lock)', () => {
  const logger = createLogger('silent');
  const schedulers: Scheduler[] = [];
  const newScheduler = () => {
    const scheduler = createScheduler({ connectionString: env.appUrl, logger });
    schedulers.push(scheduler);
    return scheduler;
  };

  afterAll(async () => {
    await Promise.all(schedulers.map((scheduler) => scheduler.stop()));
  });

  const gate = () => {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  };

  it('never runs the same job twice at once, within or across instances', async () => {
    const release = gate();
    const started = gate();
    let runs = 0;
    const job = {
      name: 'test.blocking',
      intervalMs: 60_000,
      run: async () => {
        runs += 1;
        started.open();
        await release.opened;
      },
    };
    const a = newScheduler();
    const b = newScheduler();
    a.register(job);
    b.register(job);

    const first = a.runOnce(job.name);
    await started.opened;
    expect(await b.runOnce(job.name)).toBe('skipped'); // other instance: database lock
    expect(await a.runOnce(job.name)).toBe('skipped'); // same instance: still running
    release.open();
    expect(await first).toBe('ran');
    expect(runs).toBe(1);

    expect(await b.runOnce(job.name)).toBe('ran'); // the lock was released
    expect(runs).toBe(2);
  });

  it('releases the lock when a job fails', async () => {
    const scheduler = newScheduler();
    let attempts = 0;
    scheduler.register({
      name: 'test.failing',
      intervalMs: 60_000,
      run: () => {
        attempts += 1;
        return Promise.reject(new Error('job error'));
      },
    });
    expect(await scheduler.runOnce('test.failing')).toBe('failed');
    expect(await scheduler.runOnce('test.failing')).toBe('failed');
    expect(attempts).toBe(2);
  });

  it('keeps timed runs from two instances from overlapping', async () => {
    let active = 0;
    let maxActive = 0;
    let completed = 0;
    const job = {
      name: 'test.timed',
      intervalMs: 1000,
      run: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        active -= 1;
        completed += 1;
      },
    };
    const a = newScheduler();
    const b = newScheduler();
    a.register(job);
    b.register(job);
    a.start();
    b.start();
    await new Promise((resolve) => setTimeout(resolve, 5500));
    await Promise.all([a.stop(), b.stop()]);
    expect(completed).toBeGreaterThanOrEqual(1);
    expect(maxActive).toBe(1);
  });

  it('rejects unsafe registrations', () => {
    const scheduler = newScheduler();
    expect(() => {
      scheduler.register({ name: 'x', intervalMs: 10, run: () => Promise.resolve() });
    }).toThrow(/intervalMs/);
    scheduler.register({ name: 'y', intervalMs: 1000, run: () => Promise.resolve() });
    expect(() => {
      scheduler.register({ name: 'y', intervalMs: 1000, run: () => Promise.resolve() });
    }).toThrow(/already registered/);
  });
});

describe('admin requests (maker-checker, §4.3, D-36)', () => {
  const create = async () => {
    const admin = await env.make.user({ roles: ['ADMIN'] });
    const beneficiary = await env.make.user({ roles: ['REQUESTER'] });
    const request = await withTransaction(env.db, (tx) =>
      createAdminRequest(tx, {
        type: 'ROLE_GRANT',
        payload: { role: 'AUDITOR' },
        beneficiaryUserId: beneficiary.id,
        requestedById: admin.id,
        correlationId: 'cor_admin_request',
      }),
    );
    return { admin, beneficiary, request };
  };
  const decide = (
    id: string,
    decidedById: string,
    decision: 'APPROVED' | 'REJECTED',
    reason?: string,
  ) =>
    withTransaction(env.db, (tx) =>
      decideAdminRequest(tx, {
        id,
        decidedById,
        decision,
        reason,
        correlationId: 'cor_decide',
        now: new Date(),
      }),
    );
  const codeOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
    return 'OK';
  };

  it('is audited when created and decided', async () => {
    const { request } = await create();
    const checker = await env.make.user({ roles: ['SENIOR_MANAGEMENT'] });
    const decided = await decide(request.id, checker.id, 'APPROVED');
    expect(decided).toMatchObject({ status: 'APPROVED', decidedById: checker.id });
    const actions = await env.db.auditLog.findMany({
      where: { entityType: 'admin_request', entityId: request.id },
      orderBy: { seq: 'asc' },
      select: { action: true },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'admin_request.created',
      'admin_request.approved',
    ]);
  });

  it('refuses the requester and the beneficiary as deciders', async () => {
    const { admin, beneficiary, request } = await create();
    expect(await codeOf(decide(request.id, admin.id, 'APPROVED'))).toBe('RULE_VIOLATION');
    expect(await codeOf(decide(request.id, beneficiary.id, 'APPROVED'))).toBe('RULE_VIOLATION');
    expect(
      (await env.db.adminRequest.findUniqueOrThrow({ where: { id: request.id } })).status,
    ).toBe('PENDING');
  });

  it('requires a reason to reject, and refuses a second decision', async () => {
    const { request } = await create();
    const checker = await env.make.user({ roles: ['SENIOR_MANAGEMENT'] });
    expect(await codeOf(decide(request.id, checker.id, 'REJECTED', '  '))).toBe(
      'VALIDATION_FAILED',
    );
    expect(await codeOf(decide(request.id, checker.id, 'REJECTED', 'Not justified'))).toBe('OK');
    expect(await codeOf(decide(request.id, checker.id, 'APPROVED'))).toBe('STATE_CONFLICT');
  });

  it('lets exactly one of two concurrent decisions win', async () => {
    const { request } = await create();
    const [c1, c2] = await Promise.all([
      env.make.user({ roles: ['SENIOR_MANAGEMENT'] }),
      env.make.user({ roles: ['SENIOR_MANAGEMENT'] }),
    ]);
    const outcomes = await Promise.all([
      codeOf(decide(request.id, c1.id, 'APPROVED')),
      codeOf(decide(request.id, c2.id, 'REJECTED', 'Concurrent')),
    ]);
    expect(outcomes.sort()).toEqual(['OK', 'STATE_CONFLICT']);
    expect((await verifyAuditChain(env.db)).valid).toBe(true);
  });

  it('answers NOT_FOUND for an unknown request', async () => {
    const checker = await env.make.user({ roles: ['SENIOR_MANAGEMENT'] });
    expect(
      await codeOf(decide('0196f1a0-0000-7000-8000-00000000dead', checker.id, 'APPROVED')),
    ).toBe('NOT_FOUND');
  });
});

describe('settings fallback and test sessions', () => {
  it('uses the default when no row exists, and when a stored value is invalid', async () => {
    expect(await getSetting(env.db, 'CFG-09.absolute_session_hours')).toBe(8);
    await env.db.appSetting.create({
      data: { key: 'CFG-09.absolute_session_hours', value: 'many' },
    });
    expect(await getSetting(env.db, 'CFG-09.absolute_session_hours')).toBe(8);
    await env.db.appSetting.update({
      where: { key: 'CFG-09.absolute_session_hours' },
      data: { value: 3 },
    });
    expect(await getSetting(env.db, 'CFG-09.absolute_session_hours')).toBe(3);
  });

  it('refuses to create a test session in production', async () => {
    const user = await env.make.user();
    const previous = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    try {
      await expect(createTestSession(env.db, { userId: user.id })).rejects.toThrow(
        /disabled in production/,
      );
    } finally {
      process.env['NODE_ENV'] = previous;
    }
  });
});
