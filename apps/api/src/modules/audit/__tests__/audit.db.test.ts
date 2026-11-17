// D1 integration tests (real PostgreSQL): query and filters, chain verification that detects a
// tampered entry, protected export (Auditor + step-up, manifest checksum, audited), the daily pin
// event, and scenario 18 (the Auditor's writes are refused).
import { createHash } from 'node:crypto';

import {
  AuditExportResponse,
  AuditLogPage,
  AuditVerifyResponse,
  ErrorResponse,
  type Role,
} from '@naqsh/contracts';
import type { Express } from 'express';
import request from 'supertest';

import { createApp } from '../../../app.js';
import {
  APP_ORIGIN,
  type CoreTestEnv,
  ORIGIN_SECRET,
  setupCoreDatabase,
} from '../../../core/__tests__/support/core-db.js';
import { csrfTokenFor } from '../../../core/http/csrf.js';
import { ORIGIN_SECRET_HEADER } from '../../../core/http/security.js';
import { createTestSession } from '../../../core/testing/test-sessions.js';
import { withTransaction, writeAudit } from '../../../core/index.js';
import { createAuthModule, createMemoryMailer } from '../../auth/index.js';
import { buildModuleRoutes } from '../../index.js';
import { pinDailyHash } from '../index.js';

let env: CoreTestEnv;
let app: Express;

beforeAll(async () => {
  env = await setupCoreDatabase();
  const core = env.deps();
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, { routes: buildModuleRoutes(core, auth.routes) });
});

afterAll(async () => {
  await env.teardown();
});

interface Actor {
  id: string;
  headers: Record<string, string>;
}

const actor = async (roles: Role[], options: { reauth?: boolean } = {}): Promise<Actor> => {
  const user = await env.make.user({ roles });
  const session = await createTestSession(env.db, {
    userId: user.id,
    reauthAt: options.reauth ? new Date() : null,
  });
  return {
    id: user.id,
    headers: {
      Cookie: session.cookie,
      'X-CSRF-Token': csrfTokenFor(env.config.AUTH_SECRET, session.sessionId),
      Origin: APP_ORIGIN,
      [ORIGIN_SECRET_HEADER]: ORIGIN_SECRET,
    },
  };
};

const expectError = (response: request.Response, status: number, code: string) => {
  expect(response.status).toBe(status);
  expect(ErrorResponse.parse(response.body).error.code).toBe(code);
};

const entry = (
  entityId: string,
  action = 'test.event',
  changes: Record<string, unknown> = { n: 1 },
) =>
  withTransaction(env.db, (tx) =>
    writeAudit(tx, {
      actor: { type: 'SYSTEM' },
      action,
      entityType: 'd1_test',
      entityId,
      changes,
      correlationId: `d1-${entityId}`,
    }),
  );

describe('query (§11.2)', () => {
  it('filters by entity and pages oldest first with a seq cursor; Admin and SM read, requesters do not', async () => {
    for (let i = 0; i < 5; i += 1) await entry('entity-a', `test.step_${String(i)}`);
    await entry('entity-b');
    const reader = await actor(['SENIOR_MANAGEMENT']);
    const first = AuditLogPage.parse(
      (
        await request(app)
          .get('/api/audit-logs?entityType=d1_test&entityId=entity-a&limit=3')
          .set(reader.headers)
      ).body,
    );
    expect(first.items.map((i) => i.action)).toEqual(['test.step_0', 'test.step_1', 'test.step_2']);
    expect(first.nextAfterSeq).not.toBeNull();
    const second = AuditLogPage.parse(
      (
        await request(app)
          .get(
            `/api/audit-logs?entityType=d1_test&entityId=entity-a&limit=3&afterSeq=${first.nextAfterSeq ?? ''}`,
          )
          .set(reader.headers)
      ).body,
    );
    expect(second.items.map((i) => i.action)).toEqual(['test.step_3', 'test.step_4']);
    expect(second.nextAfterSeq).toBeNull();
    // Entries carry ids, never names or emails (ND-26).
    expect(JSON.stringify(second.items)).not.toMatch(/@/);

    const admin = await actor(['ADMIN']);
    expect((await request(app).get('/api/audit-logs').set(admin.headers)).status).toBe(200);
    const requester = await actor(['REQUESTER']);
    expectError(await request(app).get('/api/audit-logs').set(requester.headers), 403, 'FORBIDDEN');
  });
});

describe('verification (§11.3)', () => {
  it('reports a valid chain, detects a tampered entry, and audits each verification', async () => {
    const auditor = await actor(['AUDITOR']);
    await entry('entity-v');
    const ok = AuditVerifyResponse.parse(
      (await request(app).post('/api/audit-logs/verify').set(auditor.headers)).body,
    );
    expect(ok).toMatchObject({ valid: true, firstInvalidSeq: null });

    const target = await env.db.auditLog.findFirstOrThrow({ where: { entityId: 'entity-v' } });
    await env.admin.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update_delete');
    try {
      await env.admin.query(`UPDATE audit_logs SET changes = '{"n": 2}'::jsonb WHERE seq = $1`, [
        target.seq.toString(),
      ]);
    } finally {
      await env.admin.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update_delete');
    }
    try {
      const bad = AuditVerifyResponse.parse(
        (await request(app).post('/api/audit-logs/verify').set(auditor.headers)).body,
      );
      expect(bad).toMatchObject({ valid: false, firstInvalidSeq: target.seq.toString() });
      // The daily pin flags the broken chain as urgent.
      await pinDailyHash(
        { db: env.db, logger: env.deps().logger, config: env.config },
        new Date('2031-01-01T08:00:00Z'),
      );
      const pin = await env.db.outboxEvent.findFirstOrThrow({
        where: { idempotencyKey: 'audit.daily_pin:2031-01-01' },
      });
      expect(pin.payload).toMatchObject({ priority: 'urgent', data: { chain_valid: false } });
    } finally {
      await env.admin.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update_delete');
      await env.admin.query(`UPDATE audit_logs SET changes = '{"n": 1}'::jsonb WHERE seq = $1`, [
        target.seq.toString(),
      ]);
      await env.admin.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update_delete');
    }
    const verified = await env.db.auditLog.count({
      where: { action: 'audit.chain_verified', actorUserId: auditor.id },
    });
    expect(verified).toBe(2);

    // Only the Auditor verifies.
    const sm = await actor(['SENIOR_MANAGEMENT']);
    expectError(
      await request(app).post('/api/audit-logs/verify').set(sm.headers),
      403,
      'FORBIDDEN',
    );
  });
});

describe('protected export (§11.4, D-37)', () => {
  it('Auditor with re-authentication gets CSV + manifest; the checksum matches; the export is audited', async () => {
    await entry('=1+1', 'test.formula');
    const stale = await actor(['AUDITOR']);
    expectError(
      await request(app)
        .post('/api/audit-logs/export')
        .set(stale.headers)
        .send({ reason: 'مراجعة' }),
      401,
      'REAUTH_REQUIRED',
    );
    const sm = await actor(['SENIOR_MANAGEMENT'], { reauth: true });
    expectError(
      await request(app).post('/api/audit-logs/export').set(sm.headers).send({ reason: 'x' }),
      403,
      'FORBIDDEN',
    );

    const auditor = await actor(['AUDITOR'], { reauth: true });
    const response = await request(app)
      .post('/api/audit-logs/export')
      .set(auditor.headers)
      .send({ reason: 'مراجعة ربع سنوية' });
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const { manifest, csv } = AuditExportResponse.parse(response.body);
    expect(manifest.exportedBy).toBe(auditor.id);
    expect(manifest.sha256).toBe(createHash('sha256').update(csv, 'utf8').digest('hex'));
    const lines = csv.replace(/^﻿/, '').trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      'seq,occurred_at,actor_type,actor_user_id,delegation_id,action,entity_type,entity_id,changes,correlation_id,prev_hash,hash',
    );
    expect(lines).toHaveLength(manifest.rowCount + 1);
    expect(lines.at(-1)?.startsWith(manifest.toSeq)).toBe(true);
    // A cell starting with a formula character is exported as text.
    expect(csv).toContain(",'=1+1,");
    expect(csv).not.toContain(',=1+1,');

    const logged = await env.db.auditLog.findFirstOrThrow({
      where: { action: 'audit.exported', actorUserId: auditor.id },
    });
    expect(logged.changes).toMatchObject({
      sha256: manifest.sha256,
      rowCount: manifest.rowCount,
      reason: 'مراجعة ربع سنوية',
    });

    // A partial range (seq values may have gaps) and an inverted range.
    const [a, b] = await env.db.auditLog.findMany({ orderBy: { seq: 'asc' }, take: 2 });
    if (!a || !b) throw new Error('expected entries');
    const part = AuditExportResponse.parse(
      (
        await request(app)
          .post('/api/audit-logs/export')
          .set(auditor.headers)
          .send({ fromSeq: Number(a.seq), toSeq: Number(b.seq), reason: 'جزء' })
      ).body,
    );
    expect(part.manifest).toMatchObject({
      fromSeq: a.seq.toString(),
      toSeq: b.seq.toString(),
      rowCount: 2,
    });
    expectError(
      await request(app)
        .post('/api/audit-logs/export')
        .set(auditor.headers)
        .send({ fromSeq: 5, toSeq: 2, reason: 'x' }),
      400,
      'VALIDATION_FAILED',
    );
  });
});

describe('daily pin (§11.3 layer 4)', () => {
  it('writes one audit.daily_pin per Riyadh day for the Auditor and Senior Management', async () => {
    const auditor = await env.make.user({ roles: ['AUDITOR'] });
    await env.make.user({ roles: ['SENIOR_MANAGEMENT'] });
    const deps = { db: env.db, logger: env.deps().logger, config: env.config };
    const day = new Date('2031-02-01T22:30:00Z'); // 01:30 on 2 Feb in Riyadh
    expect(await pinDailyHash(deps, day)).toBe(true);
    expect(await pinDailyHash(deps, new Date('2031-02-02T10:00:00Z'))).toBe(false);
    const event = await env.db.outboxEvent.findFirstOrThrow({
      where: { idempotencyKey: 'audit.daily_pin:2031-02-02' },
    });
    const last = await env.db.auditLog.findFirstOrThrow({ orderBy: { seq: 'desc' } });
    const payload = event.payload as {
      data: { last_hash: string; chain_valid: boolean };
      recipients: { user_id: string; role_in_event: string }[];
    };
    expect(payload.data).toMatchObject({ last_hash: last.hash, chain_valid: true });
    expect(payload.recipients.map((r) => r.user_id)).toContain(auditor.id);
  });
});

describe('scenario 18: every change attempted by the Auditor is refused', () => {
  it('projects, suppliers, requests, users and settings', async () => {
    const auditor = await actor(['AUDITOR'], { reauth: true });
    const attempts: [string, string, object][] = [
      ['post', '/api/projects', { code: 'PRJ-AUD', name: 'x' }],
      ['post', '/api/suppliers', { name: 'x' }],
      [
        'post',
        '/api/requests',
        {
          projectId: '0193a3a0-0000-7000-8000-000000000001',
          departmentId: '0193a3a0-0000-7000-8000-000000000002',
          supplierId: '0193a3a0-0000-7000-8000-000000000003',
          title: 'x',
          items: [{ description: 'x', quantity: '1', unit: 'u', unitPrice: '1.00' }],
        },
      ],
      ['post', '/api/departments', { name: 'x' }],
      ['patch', '/api/settings/CFG-02', { value: 1 }],
    ];
    for (const [method, path, body] of attempts) {
      const response = await (
        method === 'post' ? request(app).post(path) : request(app).patch(path)
      )
        .set(auditor.headers)
        .send(body);
      expectError(response, 403, 'FORBIDDEN');
    }
  });
});
