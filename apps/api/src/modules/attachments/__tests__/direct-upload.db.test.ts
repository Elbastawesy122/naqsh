// §14.4 upload fallback (T-05). Measured on Vercel Hobby (2026-11-17): proxied bodies above ~4.5 MB
// get 413 FUNCTION_PAYLOAD_TOO_LARGE, so uploads go straight to the Railway origin with a
// single-use token. Acceptance: a ~5 MB file uploads; the token is single-use, bound to its
// operation, target and session; CORS only for the app origin; the B2 checks still apply.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AttachmentDto, UploadTokenResponse } from '@naqsh/contracts';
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
import { buildDirectUploads, buildModuleRoutes } from '../../index.js';
import { exe, pdf } from './samples.js';

const PUBLIC = 'https://api.naqsh.example';
let env: CoreTestEnv;
let app: Express;
let storageDir: string;
let storage: ObjectStorage;

beforeAll(async () => {
  env = await setupCoreDatabase();
  storageDir = await mkdtemp(join(tmpdir(), 'naqsh-direct-'));
  storage = createFilesystemStorage(storageDir);
  const core = env.deps({ config: { UPLOAD_PUBLIC_ORIGIN: PUBLIC } });
  const auth = createAuthModule(core, { mailer: createMemoryMailer() });
  app = createApp(core, {
    routes: buildModuleRoutes(core, auth.routes, { storage }),
    directUploadRouter: buildDirectUploads(core, storage),
  });
});

afterAll(async () => {
  await env.teardown();
  await rm(storageDir, { recursive: true, force: true });
});

const world = async () => {
  const admin = await env.make.user({ roles: ['ADMIN'] });
  const user = await env.make.user({ roles: ['REQUESTER'] });
  const session = await createTestSession(env.db, { userId: user.id });
  const headers = {
    Cookie: session.cookie,
    'X-CSRF-Token': csrfTokenFor(env.config.AUTH_SECRET, session.sessionId),
    Origin: APP_ORIGIN,
    [ORIGIN_SECRET_HEADER]: ORIGIN_SECRET,
  };
  const project = await env.make.project({ memberIds: [user.id] });
  const draft = await env.make.purchaseRequest({
    requesterId: user.id,
    projectId: project.id,
    departmentId: (await env.make.department()).id,
    supplierId: (await env.make.supplier({ createdById: admin.id })).id,
  });
  return { user, session, headers, draft };
};

const tokenFor = async (headers: Record<string, string>, requestNo: string) => {
  const res = await request(app)
    .post(`/api/requests/${requestNo}/attachments/upload-token`)
    .set(headers);
  expect(res.status).toBe(200);
  return UploadTokenResponse.parse(res.body);
};
const direct = (path: string, token: string | null, file: Buffer, origin = APP_ORIGIN) => {
  const req = request(app).post(path).set('Origin', origin);
  if (token) req.set('X-Upload-Token', token);
  return req
    .field('category', 'QUOTATION')
    .attach('file', file, { filename: 'quote.pdf', contentType: 'application/pdf' });
};
const pathOf = (requestNo: string) => `/uploads/v1/requests/${requestNo}/attachments`;
/** A valid PDF padded to ~4.9 MB (below the 5 MB CFG-03 limit, above Vercel's 4.5 MB). */
const bigPdf = () => pdf('', [Buffer.alloc(Math.round(4.9 * 1024 * 1024) - 2048, 0x20)]);

describe('direct upload with a single-use token', () => {
  it('issues a token and an upload URL on the public API origin', async () => {
    const w = await world();
    const t = await tokenFor(w.headers, w.draft.requestNo);
    expect(t.uploadUrl).toBe(`${PUBLIC}${pathOf(w.draft.requestNo)}`);
    expect(Date.parse(t.expiresAt) - Date.now()).toBeLessThanOrEqual(5 * 60_000);
  });

  it('uploads a ~4.9 MB file once; the same token cannot be used again', async () => {
    const w = await world();
    const t = await tokenFor(w.headers, w.draft.requestNo);
    const file = bigPdf();
    expect(file.length).toBeGreaterThan(4.5 * 1024 * 1024);
    const first = await direct(pathOf(w.draft.requestNo), t.token, file);
    expect(first.status).toBe(201);
    expect(first.headers['access-control-allow-origin']).toBe(APP_ORIGIN);
    expect(AttachmentDto.parse(first.body).sizeBytes).toBe(file.length);
    const replay = await direct(pathOf(w.draft.requestNo), t.token, pdf());
    expect(replay.status).toBe(401);
  });

  it('refuses a token for another request, a missing or forged token, and a revoked session', async () => {
    const w = await world();
    const other = await world();
    const t = await tokenFor(w.headers, w.draft.requestNo);
    expect((await direct(pathOf(other.draft.requestNo), t.token, pdf())).status).toBe(401);
    expect((await direct(pathOf(w.draft.requestNo), null, pdf())).status).toBe(401);
    expect((await direct(pathOf(w.draft.requestNo), `${t.token}x`, pdf())).status).toBe(401);
    const t2 = await tokenFor(w.headers, w.draft.requestNo);
    await env.db.session.update({
      where: { id: w.session.sessionId },
      data: { revokedAt: new Date() },
    });
    expect((await direct(pathOf(w.draft.requestNo), t2.token, pdf())).status).toBe(401);
  });

  it('still applies the B2 file checks (an executable is refused)', async () => {
    const w = await world();
    const t = await tokenFor(w.headers, w.draft.requestNo);
    const res = await direct(pathOf(w.draft.requestNo), t.token, exe());
    expect(res.status).toBe(400);
  });

  it('allows CORS only for the app origin', async () => {
    const w = await world();
    const ok = await request(app)
      .options(pathOf(w.draft.requestNo))
      .set('Origin', APP_ORIGIN)
      .set('Access-Control-Request-Method', 'POST');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(APP_ORIGIN);
    expect(ok.headers['access-control-allow-credentials']).toBeUndefined();
    const evil = await request(app)
      .options(pathOf(w.draft.requestNo))
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(evil.status).toBe(403);
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const t = await tokenFor(w.headers, w.draft.requestNo);
    expect(
      (await direct(pathOf(w.draft.requestNo), t.token, pdf(), 'https://evil.example')).status,
    ).toBe(403);
  });

  it('does not serve any other path on the direct origin', async () => {
    const res = await request(app).get('/uploads/v1/anything').set('Origin', APP_ORIGIN);
    expect(res.status).toBe(404);
  });
});
