// B1 integration tests (real PostgreSQL): drafts, server-side totals, editability (scenario 13),
// supplier status (scenario 15, request part), scope, supersedes, and the review-flag job.
// Acceptance: no request with an inactive supplier or out-of-scope project; no change outside
// DRAFT/REJECTED; exact totals; scope respected; flags never block or accuse, and reviews are audited.
import { ErrorResponse, PurchaseRequestDto, type Role, ReviewFlagDto } from '@naqsh/contracts';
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
import { createAuthModule, createMemoryMailer } from '../../auth/index.js';
import { buildModuleRoutes } from '../../index.js';
import { runReviewFlagDetection } from '../index.js';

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

const actor = async (roles: Role[]): Promise<Actor> => {
  const user = await env.make.user({ roles });
  const session = await createTestSession(env.db, { userId: user.id });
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

type Method = 'get' | 'post' | 'patch';
const call = (who: Actor, method: Method, path: string, body?: object) => {
  const req = request(app)[method](path).set(who.headers);
  return body === undefined ? req : req.send(body);
};
const expectError = (response: request.Response, status: number, code: string) => {
  expect(response.status).toBe(status);
  expect(ErrorResponse.parse(response.body).error.code).toBe(code);
};
const auditActions = async (entityId: string) =>
  (await env.db.auditLog.findMany({ where: { entityId }, orderBy: { seq: 'asc' } })).map(
    (a) => a.action,
  );

/** A requester who is a member of an active project, with a department and an active supplier. */
const world = async () => {
  const admin = await env.make.user({ roles: ['ADMIN'] });
  const requester = await actor(['REQUESTER']);
  const project = await env.make.project({ memberIds: [requester.id] });
  const department = await env.make.department();
  const supplier = await env.make.supplier({ createdById: admin.id });
  return { admin, requester, project, department, supplier };
};

const draftBody = (w: Awaited<ReturnType<typeof world>>, extra: object = {}) => ({
  projectId: w.project.id,
  departmentId: w.department.id,
  supplierId: w.supplier.id,
  title: 'توريد أسمنت',
  items: [
    { description: 'أسمنت بورتلاندي', quantity: '2.5', unit: 'طن', unitPrice: '10.10' },
    { description: 'نقل', quantity: '3', unit: 'رحلة', unitPrice: '150.00' },
  ],
  ...extra,
});

describe('drafts (§6.2)', () => {
  it('creates a draft with a PR number, server-computed totals and an audit entry', async () => {
    const w = await world();
    const response = await call(
      w.requester,
      'post',
      '/api/requests',
      draftBody(w, { items: [{ description: 'x', quantity: '1', unit: 'u', unitPrice: '0.335' }] }),
    );
    // 0.335 is not a Money value (two decimals at most): refused before anything is stored.
    expectError(response, 400, 'VALIDATION_FAILED');

    const created = await call(
      w.requester,
      'post',
      '/api/requests',
      draftBody(w, {
        items: [
          { description: 'أسمنت بورتلاندي', quantity: '2.5', unit: 'طن', unitPrice: '10.10' },
          { description: 'نقل', quantity: '0.333', unit: 'رحلة', unitPrice: '100.05' },
        ],
      }),
    );
    expect(created.status).toBe(201);
    const dto = PurchaseRequestDto.parse(created.body);
    expect(dto.requestNo).toMatch(/^PR-\d{4}-\d{5}$/);
    expect(dto.status).toBe('DRAFT');
    // 2.5 × 10.10 = 25.25; 0.333 × 100.05 = 33.31665 → 33.32 (half-up); total 58.57.
    expect(dto.items.map((i) => i.lineTotal)).toEqual(['25.25', '33.32']);
    expect(dto.totalAmount).toBe('58.57');
    expect(dto.supplier.id).toBe(w.supplier.id);
    expect(dto.priority).toBe('NORMAL');
    expect(await auditActions(dto.id)).toEqual(['request.created']);
  });

  it('refuses client-sent totals or status (strict input)', async () => {
    const w = await world();
    expectError(
      await call(w.requester, 'post', '/api/requests', draftBody(w, { totalAmount: '1.00' })),
      400,
      'VALIDATION_FAILED',
    );
    expectError(
      await call(w.requester, 'post', '/api/requests', draftBody(w, { status: 'APPROVED' })),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('requires a reason for URGENT, budget overrun and quotation exceptions', async () => {
    const w = await world();
    for (const extra of [
      { requestedPriority: 'URGENT' },
      { budgetExceeded: true },
      { quoteException: 'SOLE_SOURCE' },
    ]) {
      expectError(
        await call(w.requester, 'post', '/api/requests', draftBody(w, extra)),
        400,
        'VALIDATION_FAILED',
      );
    }
  });

  it('scenario 15: no request with an unapproved or suspended supplier', async () => {
    const w = await world();
    for (const status of ['PENDING_APPROVAL', 'SUSPENDED', 'REJECTED'] as const) {
      const supplier = await env.make.supplier({ createdById: w.admin.id, status });
      expectError(
        await call(w.requester, 'post', '/api/requests', draftBody(w, { supplierId: supplier.id })),
        422,
        'RULE_VIOLATION',
      );
    }
  });

  it('no request in a project outside the requester scope, or archived', async () => {
    const w = await world();
    const other = await env.make.project();
    expectError(
      await call(w.requester, 'post', '/api/requests', draftBody(w, { projectId: other.id })),
      422,
      'RULE_VIOLATION',
    );
    await env.db.project.update({
      where: { id: w.project.id },
      data: { status: 'ARCHIVED', archivedAt: new Date() },
    });
    expectError(
      await call(w.requester, 'post', '/api/requests', draftBody(w)),
      422,
      'RULE_VIOLATION',
    );
  });

  it('edits with a version check and refreshes the supplier snapshot (D-22)', async () => {
    const w = await world();
    const dto = PurchaseRequestDto.parse(
      (await call(w.requester, 'post', '/api/requests', draftBody(w))).body,
    );
    await env.db.supplier.update({ where: { id: w.supplier.id }, data: { name: 'اسم جديد' } });
    const edit = {
      version: dto.version,
      supplierId: w.supplier.id,
      title: 'عنوان معدل',
      items: [{ description: 'حديد', quantity: '4', unit: 'طن', unitPrice: '2500.00' }],
    };
    const updated = PurchaseRequestDto.parse(
      (await call(w.requester, 'patch', `/api/requests/${dto.requestNo}`, edit)).body,
    );
    expect(updated.version).toBe(dto.version + 1);
    expect(updated.totalAmount).toBe('10000.00');
    expect(updated.supplier.name).toBe('اسم جديد');
    expect(updated.requestNo).toBe(dto.requestNo);
    // Stale version.
    expectError(
      await call(w.requester, 'patch', `/api/requests/${dto.requestNo}`, edit),
      409,
      'VERSION_CONFLICT',
    );
    // Project and department can't change (D-08, D-09): not part of the edit contract.
    expectError(
      await call(w.requester, 'patch', `/api/requests/${dto.requestNo}`, {
        ...edit,
        version: updated.version,
        projectId: w.project.id,
      }),
      400,
      'VALIDATION_FAILED',
    );
    // Only the requester edits: another requester sees nothing.
    const stranger = await actor(['REQUESTER']);
    expectError(
      await call(stranger, 'patch', `/api/requests/${dto.requestNo}`, {
        ...edit,
        version: updated.version,
      }),
      404,
      'NOT_FOUND',
    );
    expect(await auditActions(dto.id)).toEqual(['request.created', 'request.updated']);
  });

  it('cancels a draft with a reason', async () => {
    const w = await world();
    const dto = PurchaseRequestDto.parse(
      (await call(w.requester, 'post', '/api/requests', draftBody(w))).body,
    );
    const cancelled = PurchaseRequestDto.parse(
      (
        await call(w.requester, 'post', `/api/requests/${dto.requestNo}/cancel`, {
          version: dto.version,
          reason: 'لم يعد مطلوبًا',
        })
      ).body,
    );
    expect(cancelled.status).toBe('CANCELLED');
    expect(await auditActions(dto.id)).toEqual(['request.created', 'request.cancelled']);
  });
});

describe('scenario 13: no change after approval', () => {
  it('refuses edit and cancel of APPROVED and PENDING requests; supersede creates a new draft', async () => {
    const w = await world();
    const approved = await env.make.purchaseRequest({
      requesterId: w.requester.id,
      projectId: w.project.id,
      departmentId: w.department.id,
      supplierId: w.supplier.id,
      status: 'APPROVED',
    });
    const edit = {
      version: approved.version,
      supplierId: w.supplier.id,
      title: 'x',
      items: [{ description: 'x', quantity: '1', unit: 'u', unitPrice: '1.00' }],
    };
    expectError(
      await call(w.requester, 'patch', `/api/requests/${approved.requestNo}`, edit),
      409,
      'STATE_CONFLICT',
    );
    expectError(
      await call(w.requester, 'post', `/api/requests/${approved.requestNo}/cancel`, {
        version: approved.version,
        reason: 'x',
      }),
      409,
      'STATE_CONFLICT',
    );

    const pending = await env.make.purchaseRequest({
      requesterId: w.requester.id,
      projectId: w.project.id,
      departmentId: w.department.id,
      supplierId: w.supplier.id,
      status: 'PENDING_APPROVAL',
    });
    expectError(
      await call(w.requester, 'patch', `/api/requests/${pending.requestNo}`, {
        ...edit,
        version: pending.version,
      }),
      409,
      'STATE_CONFLICT',
    );
    // A pending request is edited by withdrawing it (C1), not by superseding it.
    expectError(
      await call(w.requester, 'post', `/api/requests/${pending.requestNo}/supersede`, {
        reason: 'x',
      }),
      409,
      'STATE_CONFLICT',
    );

    const next = await call(w.requester, 'post', `/api/requests/${approved.requestNo}/supersede`, {
      reason: 'تعديل الكمية بعد الاعتماد',
    });
    expect(next.status).toBe(201);
    const copy = PurchaseRequestDto.parse(next.body);
    expect(copy.status).toBe('DRAFT');
    expect(copy.requestNo).not.toBe(approved.requestNo);
    expect(copy.supersedesRequestNo).toBe(approved.requestNo);
    expect(copy.totalAmount).toBe(approved.totalAmount.toFixed(2));
    expect(await auditActions(approved.id)).toEqual(['request.superseded']);
    // The approved request itself is unchanged.
    const after = await env.db.purchaseRequest.findUniqueOrThrow({ where: { id: approved.id } });
    expect(after.status).toBe('APPROVED');
    expect(after.version).toBe(approved.version);
  });
});

describe('reading requests (§8.2 scope, D-12 order)', () => {
  it('requester sees own; PM sees the project except drafts; Finance sees all but drafts', async () => {
    const w = await world();
    const pm = await actor(['PROJECT_MANAGER']);
    await env.db.project.update({ where: { id: w.project.id }, data: { primaryPmId: pm.id } });
    const finance = await actor(['FINANCE_MANAGER']);
    const make = (status: 'DRAFT' | 'PENDING_APPROVAL') =>
      env.make.purchaseRequest({
        requesterId: w.requester.id,
        projectId: w.project.id,
        departmentId: w.department.id,
        supplierId: w.supplier.id,
        status,
      });
    const draft = await make('DRAFT');
    const low = await make('PENDING_APPROVAL');
    await env.db.purchaseRequest.update({ where: { id: low.id }, data: { priority: 'LOW' } });
    const urgent = await make('PENDING_APPROVAL');
    await env.db.purchaseRequest.update({
      where: { id: urgent.id },
      data: { priority: 'URGENT', requestedPriority: 'URGENT', urgencyReason: 'توقف العمل' },
    });

    const list = async (who: Actor) =>
      (
        (await call(who, 'get', `/api/requests?projectId=${w.project.id}`)).body as {
          items: { requestNo: string }[];
        }
      ).items.map((i) => i.requestNo);

    expect(await list(w.requester)).toEqual([urgent.requestNo, draft.requestNo, low.requestNo]);
    expect(await list(pm)).toEqual([urgent.requestNo, low.requestNo]);
    expect(await list(finance)).toEqual([urgent.requestNo, low.requestNo]);

    expect((await call(pm, 'get', `/api/requests/${low.requestNo}`)).status).toBe(200);
    expectError(await call(pm, 'get', `/api/requests/${draft.requestNo}`), 404, 'NOT_FOUND');
    const stranger = await actor(['REQUESTER']);
    expectError(await call(stranger, 'get', `/api/requests/${low.requestNo}`), 404, 'NOT_FOUND');
    const outsiderPm = await actor(['PROJECT_MANAGER']);
    expectError(await call(outsiderPm, 'get', `/api/requests/${low.requestNo}`), 404, 'NOT_FOUND');
  });
});

describe('review flags (§5.4)', () => {
  it('flags a possible duplicate once, never blocks, and records the Finance review', async () => {
    const w = await world();
    const submitted = async (description: string, unitPrice: string) => {
      const row = await env.make.purchaseRequest({
        requesterId: w.requester.id,
        projectId: w.project.id,
        departmentId: w.department.id,
        supplierId: w.supplier.id,
        status: 'PENDING_APPROVAL',
        items: [{ description, quantity: '1', unitPrice }],
      });
      await env.make.approvalCycle({ requestId: row.id, chain: ['PM'] });
      return row;
    };
    const first = await submitted('أسمنت بورتلاندي مقاوم', '1000.00');
    const second = await submitted('حديد تسليح 16 مم', '1005.00');

    const deps = { db: env.db, logger: env.deps().logger, config: env.config };
    await runReviewFlagDetection(deps, new Date());
    const again = await runReviewFlagDetection(deps, new Date());
    expect(again.created).toBe(0);

    const flags = await env.db.reviewFlag.findMany({
      where: { OR: [{ requestId: { in: [first.id, second.id] } }] },
    });
    expect(flags.map((f) => f.type)).toEqual(['POSSIBLE_DUPLICATE']);
    const [flag] = flags;
    if (!flag) throw new Error('no flag');
    expect(flag.requestId).toBe(second.id);
    expect(flag.relatedRequestId).toBe(first.id);
    expect(
      await env.db.outboxEvent.count({
        where: { eventType: 'review_flag.created', idempotencyKey: { contains: second.id } },
      }),
    ).toBe(1);
    // Never blocks: both requests keep their status.
    for (const id of [first.id, second.id]) {
      expect((await env.db.purchaseRequest.findUniqueOrThrow({ where: { id } })).status).toBe(
        'PENDING_APPROVAL',
      );
    }

    // Only Finance (and Senior Management, Auditor) read flags; only Finance reviews them.
    expectError(await call(w.requester, 'get', '/api/review-flags'), 403, 'FORBIDDEN');
    const auditor = await actor(['AUDITOR']);
    expect((await call(auditor, 'get', '/api/review-flags?status=OPEN')).status).toBe(200);
    expectError(
      await call(auditor, 'post', `/api/review-flags/${flag.id}/review`, {
        status: 'NO_ISSUE',
        note: 'x',
      }),
      403,
      'FORBIDDEN',
    );

    const finance = await actor(['FINANCE_MANAGER']);
    const reviewed = ReviewFlagDto.parse(
      (
        await call(finance, 'post', `/api/review-flags/${flag.id}/review`, {
          status: 'NO_ISSUE',
          note: 'طلبان مختلفان لمرحلتين',
        })
      ).body,
    );
    expect(reviewed.status).toBe('NO_ISSUE');
    expect(reviewed.requestNo).toBe(second.requestNo);
    expectError(
      await call(finance, 'post', `/api/review-flags/${flag.id}/review`, {
        status: 'FOLLOW_UP',
        note: 'x',
      }),
      409,
      'STATE_CONFLICT',
    );
    expect(await auditActions(flag.id)).toEqual(['review_flag.reviewed']);
  });

  it('same project and supplier alone raises nothing', async () => {
    const w = await world();
    const ids: string[] = [];
    for (const [description, unitPrice] of [
      ['أسمنت بورتلاندي مقاوم', '1000.00'],
      // Below the v2.1 Finance threshold (7,500) together, so no split crossing applies.
      ['خدمات تركيب زجاج واجهات', '6000.00'],
    ] as const) {
      const row = await env.make.purchaseRequest({
        requesterId: w.requester.id,
        projectId: w.project.id,
        departmentId: w.department.id,
        supplierId: w.supplier.id,
        status: 'PENDING_APPROVAL',
        items: [{ description, quantity: '1', unitPrice }],
      });
      await env.make.approvalCycle({ requestId: row.id, chain: ['PM'] });
      ids.push(row.id);
    }
    await runReviewFlagDetection(
      { db: env.db, logger: env.deps().logger, config: env.config },
      new Date(),
    );
    expect(await env.db.reviewFlag.count({ where: { requestId: { in: ids } } })).toBe(0);
  });
});
