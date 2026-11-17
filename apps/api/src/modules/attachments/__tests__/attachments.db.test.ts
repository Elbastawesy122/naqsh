// B2 integration tests (real PostgreSQL, filesystem storage in a temp directory).
// Acceptance: scenario 16 in every case; a user from another project is refused; replacing keeps
// the original; nothing is ever deleted from the bucket; a 5 MB upload works through the API.
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AttachmentDto, ErrorResponse, type Role } from '@naqsh/contracts';
import type { Express } from 'express';
import request from 'supertest';

import { createApp } from '../../../app.js';
import {
  APP_ORIGIN,
  type CoreTestEnv,
  ORIGIN_SECRET,
  setupCoreDatabase,
} from '../../../core/__tests__/support/core-db.js';
import { createFilesystemStorage, type ObjectStorage } from '../../../core/index.js';
import { csrfTokenFor } from '../../../core/http/csrf.js';
import { ORIGIN_SECRET_HEADER } from '../../../core/http/security.js';
import { createTestSession } from '../../../core/testing/test-sessions.js';
import { createAuthModule, createMemoryMailer } from '../../auth/index.js';
import { buildModuleRoutes } from '../../index.js';
import { countQuotations } from '../index.js';
import { docx, exe, pdf, png } from './samples.js';

let env: CoreTestEnv;
let app: Express;
let storageDir: string;
let storage: ObjectStorage;

beforeAll(async () => {
  env = await setupCoreDatabase();
  storageDir = await mkdtemp(join(tmpdir(), 'naqsh-b2-'));
  storage = createFilesystemStorage(storageDir);
  const core = env.deps();
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, { routes: buildModuleRoutes(core, auth.routes, { storage }) });
});

afterAll(async () => {
  await env.teardown();
  await rm(storageDir, { recursive: true, force: true });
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

const expectError = (response: request.Response, status: number, code: string) => {
  expect(response.status).toBe(status);
  // Downloads are read as raw bytes, so an error body arrives as a Buffer of JSON.
  const body: unknown = Buffer.isBuffer(response.body)
    ? JSON.parse(response.body.toString('utf8'))
    : response.body;
  expect(ErrorResponse.parse(body).error.code).toBe(code);
};

const upload = (who: Actor, path: string, file: Buffer, name: string, category = 'QUOTATION') =>
  request(app)
    .post(path)
    .set(who.headers)
    .field('category', category)
    .attach('file', file, { filename: name, contentType: 'application/octet-stream' });

const download = (who: Actor, id: string) =>
  request(app)
    .get(`/api/attachments/${id}/download`)
    .set(who.headers)
    .buffer(true)
    .parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        done(null, Buffer.concat(chunks));
      });
    });

/** A requester's DRAFT in a project with a PM, plus a supplier. */
const world = async () => {
  const admin = await env.make.user({ roles: ['ADMIN'] });
  const requester = await actor(['REQUESTER']);
  const pm = await actor(['PROJECT_MANAGER']);
  const project = await env.make.project({ memberIds: [requester.id], primaryPmId: pm.id });
  const department = await env.make.department();
  const supplier = await env.make.supplier({ createdById: admin.id });
  const draft = await env.make.purchaseRequest({
    requesterId: requester.id,
    projectId: project.id,
    departmentId: department.id,
    supplierId: supplier.id,
  });
  return { requester, pm, project, draft, path: `/api/requests/${draft.requestNo}/attachments` };
};

const attachmentCount = (requestId: string) => env.db.attachment.count({ where: { requestId } });

describe('upload (§10.1)', () => {
  it('accepts a PDF quotation: random key, SHA-256, NOT_SCANNED, audited, event written', async () => {
    const w = await world();
    const file = pdf();
    const response = await upload(w.requester, w.path, file, '..\\عرض سعر 1.pdf');
    expect(response.status).toBe(201);
    const dto = AttachmentDto.parse(response.body);
    expect(dto).toMatchObject({
      category: 'QUOTATION',
      originalName: 'عرض سعر 1.pdf',
      detectedMime: 'application/pdf',
      sizeBytes: file.length,
      sha256: createHash('sha256').update(file).digest('hex'),
      validationStatus: 'ACCEPTED',
      scanStatus: 'NOT_SCANNED',
      status: 'ACTIVE',
    });
    const row = await env.db.attachment.findUniqueOrThrow({ where: { id: dto.id } });
    expect(row.storageKey).toMatch(/^attachments\/[0-9a-f-]{36}$/);
    expect(row.storageKey).not.toContain('عرض');
    expect((await storage.get(row.storageKey)).body.equals(file)).toBe(true);
    const audit = await env.db.auditLog.findMany({ where: { entityId: dto.id } });
    expect(audit.map((a) => a.action)).toEqual(['attachment.uploaded']);
    expect(
      await env.db.outboxEvent.count({
        where: {
          eventType: 'attachment.accepted',
          idempotencyKey: `attachment.accepted:${dto.id}`,
        },
      }),
    ).toBe(1);
    expect(await countQuotations(env.db, w.draft.id)).toBe(1);
  });

  it('accepts exactly 5 MB and refuses one byte more', async () => {
    const w = await world();
    const base = pdf();
    const fiveMb = Buffer.concat([base, Buffer.alloc(5 * 1024 * 1024 - base.length, 0x20)]);
    expect((await upload(w.requester, w.path, fiveMb, 'big.pdf')).status).toBe(201);
    const tooBig = Buffer.concat([fiveMb, Buffer.from(' ')]);
    expectError(await upload(w.requester, w.path, tooBig, 'big.pdf'), 400, 'VALIDATION_FAILED');
    expect(await attachmentCount(w.draft.id)).toBe(1);
  });

  it('scenario 16: fake extension, macro, PDF with JavaScript and oversize are all refused', async () => {
    const w = await world();
    const cases: [Buffer, string][] = [
      [exe(), 'invoice.pdf'],
      [pdf(), 'image.png'],
      [docx({ 'word/vbaProject.bin': 'x' }), 'letter.docx'],
      [pdf('/OpenAction << /S /JavaScript /JS (app.alert(1)) >>'), 'quote.pdf'],
      [Buffer.alloc(6 * 1024 * 1024, 0x25), 'huge.pdf'],
    ];
    for (const [file, name] of cases) {
      const response = await upload(w.requester, w.path, file, name);
      expectError(response, 400, 'VALIDATION_FAILED');
      const details = ErrorResponse.parse(response.body).error.details ?? [];
      expect(details[0]?.path).toBe('file');
    }
    expect(await attachmentCount(w.draft.id)).toBe(0);
  });

  it('only the requester, and only in DRAFT or REJECTED; a bad category is refused', async () => {
    const w = await world();
    const finance = await actor(['FINANCE_MANAGER']); // no requests.manage_own
    expectError(await upload(finance, w.path, pdf(), 'a.pdf'), 403, 'FORBIDDEN');
    expectError(await upload(w.pm, w.path, pdf(), 'a.pdf'), 404, 'NOT_FOUND'); // not the requester
    const other = await actor(['REQUESTER']);
    expectError(await upload(other, w.path, pdf(), 'a.pdf'), 404, 'NOT_FOUND');
    expectError(
      await upload(w.requester, w.path, pdf(), 'a.pdf', 'DELEGATION_DOC'),
      400,
      'VALIDATION_FAILED',
    );
    await env.db.purchaseRequest.update({
      where: { id: w.draft.id },
      data: { status: 'PENDING_APPROVAL' },
    });
    expectError(await upload(w.requester, w.path, pdf(), 'a.pdf'), 409, 'STATE_CONFLICT');
  });
});

describe('download and the viewing matrix (§8.3)', () => {
  it('serves the bytes as an attachment with nosniff, audited', async () => {
    const w = await world();
    const file = png();
    const dto = AttachmentDto.parse(
      (await upload(w.requester, w.path, file, 'صورة.png', 'SUPPORTING')).body,
    );
    const response = await download(w.requester, dto.id);
    expect(response.status).toBe(200);
    expect((response.body as Buffer).equals(file)).toBe(true);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['content-disposition']).toMatch(/^attachment; /);
    expect(response.headers['content-disposition']).toContain(
      `filename*=UTF-8''${encodeURIComponent('صورة.png')}`,
    );
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['cache-control']).toBe('private, no-store');
    const actions = (await env.db.auditLog.findMany({ where: { entityId: dto.id } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(['attachment.uploaded', 'attachment.downloaded']);
  });

  it('before submission only the requester; after it, project PM and Finance; never Admin or another project', async () => {
    const w = await world();
    const dto = AttachmentDto.parse((await upload(w.requester, w.path, pdf(), 'q.pdf')).body);
    const finance = await actor(['FINANCE_MANAGER']);
    const auditor = await actor(['AUDITOR']);
    const admin = await actor(['ADMIN']);
    const otherPm = await actor(['PROJECT_MANAGER']);
    await env.make.project({ primaryPmId: otherPm.id });

    for (const who of [w.pm, finance, auditor, admin, otherPm]) {
      expectError(await download(who, dto.id), 404, 'NOT_FOUND');
    }
    await env.db.purchaseRequest.update({
      where: { id: w.draft.id },
      data: { status: 'PENDING_APPROVAL' },
    });
    for (const who of [w.requester, w.pm, finance, auditor]) {
      expect((await download(who, dto.id)).status).toBe(200);
    }
    for (const who of [admin, otherPm]) {
      expectError(await download(who, dto.id), 404, 'NOT_FOUND');
    }
    // The list follows the same rules.
    expect((await request(app).get(w.path).set(finance.headers)).status).toBe(200);
    expectError(await request(app).get(w.path).set(admin.headers), 404, 'NOT_FOUND');
  });
});

describe('void and replace keep the original (§10.4)', () => {
  it('replace: new ACTIVE file, original REPLACED and still downloadable; void needs a reason', async () => {
    const w = await world();
    const first = AttachmentDto.parse((await upload(w.requester, w.path, pdf(), 'v1.pdf')).body);
    const replaced = await upload(
      w.requester,
      `/api/attachments/${first.id}/replace`,
      pdf('/Title (v2)'),
      'v2.pdf',
    );
    expect(replaced.status).toBe(201);
    const second = AttachmentDto.parse(replaced.body);
    const original = await env.db.attachment.findUniqueOrThrow({ where: { id: first.id } });
    expect(original.status).toBe('REPLACED');
    expect(original.replacedById).toBe(second.id);
    expect(await storage.exists(original.storageKey)).toBe(true);
    expect((await download(w.requester, first.id)).status).toBe(200);

    // Replacing again from the old one is a conflict; a dangerous replacement is refused.
    expectError(
      await upload(w.requester, `/api/attachments/${first.id}/replace`, pdf(), 'v3.pdf'),
      409,
      'STATE_CONFLICT',
    );
    expectError(
      await upload(w.requester, `/api/attachments/${second.id}/replace`, exe(), 'v3.pdf'),
      400,
      'VALIDATION_FAILED',
    );

    const voidPath = `/api/attachments/${second.id}/void`;
    expectError(
      await request(app).post(voidPath).set(w.requester.headers).send({}),
      400,
      'VALIDATION_FAILED',
    );
    const voided = await request(app)
      .post(voidPath)
      .set(w.requester.headers)
      .send({ reason: 'عرض منتهي الصلاحية' });
    expect(AttachmentDto.parse(voided.body).status).toBe('VOIDED');
    expectError(
      await request(app).post(voidPath).set(w.requester.headers).send({ reason: 'x' }),
      409,
      'STATE_CONFLICT',
    );

    const list = (await request(app).get(w.path).set(w.requester.headers)).body as {
      items: { id: string; status: string }[];
    };
    expect(list.items.map((i) => [i.id, i.status])).toEqual([
      [first.id, 'REPLACED'],
      [second.id, 'VOIDED'],
    ]);
    expect(await countQuotations(env.db, w.draft.id)).toBe(0);
    const actions = (
      await env.db.auditLog.findMany({
        where: { entityId: { in: [first.id, second.id] } },
        orderBy: { seq: 'asc' },
      })
    ).map((a) => a.action);
    expect(actions).toEqual([
      'attachment.uploaded',
      'attachment.uploaded',
      'attachment.replaced',
      'attachment.downloaded',
      'attachment.voided',
    ]);
  });

  it('no delete endpoint exists', async () => {
    const w = await world();
    const dto = AttachmentDto.parse((await upload(w.requester, w.path, pdf(), 'a.pdf')).body);
    expect(
      (await request(app).delete(`/api/attachments/${dto.id}`).set(w.requester.headers)).status,
    ).toBe(404);
    expect(await env.db.attachment.count({ where: { id: dto.id } })).toBe(1);
  });
});
