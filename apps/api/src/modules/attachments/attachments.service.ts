// Request attachments (B2, §8.3, §10; D-31, D-33, D-34, D-51, ND-22; scenario 16).
//
// - Upload: the requester, while the request is DRAFT or REJECTED (any change to the attachments
//   is a change to the request, D-03). Each file passes §10.1 (file-inspection.ts) before anything
//   is stored. The object key is random; the original name lives in the database only. The bytes
//   go to the private bucket first, then the row is written; if the row fails, an unreferenced
//   object remains (never deleted, §10.4) and is harmless.
// - Void and replace keep the original: it stays in the database, the bucket and the history.
// - Download: through the backend only, after the session, the request scope and the §8.3 viewing
//   matrix; audited; served as an attachment with nosniff.
// - `attachment.accepted` is written to the outbox (no content, no file name).
import { createHash, randomUUID } from 'node:crypto';

import type { AttachmentDto } from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  appUrl,
  type AuthSession,
  type Config,
  type Db,
  enqueueEvent,
  getSettings,
  type Logger,
  type ObjectStorage,
  projectsOfUser,
  type Tx,
  withTransaction,
  writeAudit,
} from '../../core/index.js';

import { readableWhere } from '../requests/index.js';
import { inspectFile, REJECTION_MESSAGES, sanitizeFileName } from './file-inspection.js';
import type { Upload } from './multipart.js';

export type UploadCategory = 'QUOTATION' | 'EXCEPTION_SUPPORT' | 'SUPPORTING';

export interface AttachmentDeps {
  readonly db: Db;
  readonly storage: ObjectStorage;
  readonly logger: Logger;
  readonly config: Pick<Config, 'APP_ORIGINS'>;
}

type Row = Awaited<ReturnType<Db['attachment']['findUniqueOrThrow']>>;

export const toAttachmentDto = (row: Row): z.input<typeof AttachmentDto> => ({
  id: row.id,
  category: row.category,
  originalName: row.originalName,
  detectedMime: row.detectedMime as z.input<typeof AttachmentDto>['detectedMime'],
  sizeBytes: row.sizeBytes,
  sha256: row.sha256,
  validationStatus: row.validationStatus,
  scanStatus: row.scanStatus,
  status: row.status,
  replacedById: row.replacedById,
  uploadedBy: row.uploadedById,
  createdAt: row.createdAt.toISOString(),
});

// ------------------------------------------------------------------------------------------------
// Viewing matrix (§8.3)
// ------------------------------------------------------------------------------------------------

/** Roles that see the attachments of every submitted request. Admin never does (§8.3, §2). */
const ALL_SUBMITTED = new Set([
  'FINANCE_MANAGER',
  'CEO',
  'DEPUTY_CEO',
  'SENIOR_MANAGEMENT',
  'AUDITOR',
]);

interface RequestFacts {
  readonly id: string;
  readonly requesterId: string;
  readonly projectId: string;
  readonly status: string;
}

export const canViewAttachments = async (
  db: Db | Tx,
  actor: Pick<AuthSession, 'userId' | 'roles'>,
  request: RequestFacts,
): Promise<boolean> => {
  if (request.requesterId === actor.userId) return true;
  if (request.status === 'DRAFT') return false; // before submission: the requester only
  if (actor.roles.some((role) => ALL_SUBMITTED.has(role))) return true;
  if (actor.roles.includes('PROJECT_MANAGER')) {
    return (await projectsOfUser(db, actor.userId)).includes(request.projectId);
  }
  return false;
};

/** The request, if the actor may read it AND see its attachments; otherwise NOT_FOUND. */
const visibleRequest = async (db: Db, actor: AuthSession, where: object) => {
  const request = await db.purchaseRequest.findFirst({
    where: { AND: [where, await readableWhere(db, actor)] },
    select: { id: true, requestNo: true, requesterId: true, projectId: true, status: true },
  });
  if (!request || !(await canViewAttachments(db, actor, request))) throw new AppError('NOT_FOUND');
  return request;
};

// ------------------------------------------------------------------------------------------------
// Queries
// ------------------------------------------------------------------------------------------------

export const listAttachments = async (db: Db, actor: AuthSession, requestNo: string) => {
  const request = await visibleRequest(db, actor, { requestNo });
  const rows = await db.attachment.findMany({
    where: { requestId: request.id },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(toAttachmentDto);
};

/** Usable attachments of a request (C1's submission check, `evaluateQuoteRequirement`). */
export const attachmentFactsOf = async (db: Db | Tx, requestId: string) =>
  db.attachment.findMany({
    where: { requestId },
    select: { category: true, status: true, validationStatus: true },
  });

/** "Quote counting function" (§23.6 B2): active, accepted QUOTATION attachments. */
export const countQuotations = (db: Db | Tx, requestId: string): Promise<number> =>
  db.attachment.count({
    where: { requestId, category: 'QUOTATION', status: 'ACTIVE', validationStatus: 'ACCEPTED' },
  });

export const downloadAttachment = async (
  deps: AttachmentDeps,
  actor: AuthSession,
  attachmentId: string,
  correlationId: string,
  now: Date,
) => {
  const row = await deps.db.attachment.findUnique({ where: { id: attachmentId } });
  // Only request attachments are served here; delegation documents (C2) and legacy evidence (D2)
  // have their own viewers.
  if (!row?.requestId) throw new AppError('NOT_FOUND');
  await visibleRequest(deps.db, actor, { id: row.requestId });
  const object = await deps.storage.get(row.storageKey);
  await withTransaction(deps.db, (tx) =>
    writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'attachment.downloaded',
      entityType: 'attachment',
      entityId: row.id,
      changes: { requestId: row.requestId },
      correlationId,
      occurredAt: now,
    }),
  );
  return { bytes: object.body, mime: row.detectedMime, name: row.originalName };
};

// ------------------------------------------------------------------------------------------------
// Commands
// ------------------------------------------------------------------------------------------------

/** Locks the request and checks the requester may change its attachments. */
const lockEditableRequest = async (tx: Tx, actor: AuthSession, requestId: string) => {
  const rows = await tx.$queryRaw<{ requester_id: string; status: string; request_no: string }[]>`
    SELECT requester_id, status::text AS status, request_no
    FROM purchase_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
  const request = rows[0];
  if (request?.requester_id !== actor.userId) throw new AppError('NOT_FOUND');
  if (request.status !== 'DRAFT' && request.status !== 'REJECTED') {
    throw new AppError(
      'STATE_CONFLICT',
      'Attachments can only change while the request is a draft or rejected.',
    );
  }
  return request;
};

const inspectOrThrow = async (deps: AttachmentDeps, upload: Upload) => {
  const settings = await getSettings(
    deps.db,
    ['CFG-03.allowed_file_types', 'CFG-03.max_file_size_bytes'],
    deps.logger,
  );
  const result = inspectFile({
    name: upload.fileName,
    bytes: upload.bytes,
    allowedTypes: settings['CFG-03.allowed_file_types'],
    maxBytes: settings['CFG-03.max_file_size_bytes'],
  });
  if (!result.ok) {
    // The reason code only: never the file name or content (§14.5).
    deps.logger.warn('attachment rejected', { reason: result.code });
    throw new AppError('VALIDATION_FAILED', 'The file was refused.', [
      { path: 'file', message: REJECTION_MESSAGES[result.code] },
    ]);
  }
  return result;
};

const store = async (deps: AttachmentDeps, upload: Upload, mime: string) => {
  const storageKey = `attachments/${randomUUID()}`;
  await deps.storage.put(storageKey, upload.bytes, mime);
  return { storageKey, sha256: createHash('sha256').update(upload.bytes).digest('hex') };
};

interface Ctx {
  readonly correlationId: string;
  readonly now: Date;
}

const insertAccepted = async (
  tx: Tx,
  deps: AttachmentDeps,
  actor: AuthSession,
  input: {
    requestId: string;
    requestNo: string;
    category: UploadCategory;
    upload: Upload;
    mime: string;
    storageKey: string;
    sha256: string;
  },
  ctx: Ctx,
) => {
  const row = await tx.attachment.create({
    data: {
      requestId: input.requestId,
      category: input.category,
      originalName: sanitizeFileName(input.upload.fileName),
      storageKey: input.storageKey,
      detectedMime: input.mime,
      sizeBytes: input.upload.bytes.length,
      sha256: input.sha256,
      validationStatus: 'ACCEPTED',
      uploadedById: actor.userId,
      createdAt: ctx.now,
    },
  });
  await enqueueEvent(tx, {
    type: 'attachment.accepted',
    data: { attachment_id: row.id, request_id: input.requestId, category: input.category },
    recipients: [],
    idempotencyKey: `attachment.accepted:${row.id}`,
    correlationId: ctx.correlationId,
    links: { primary: appUrl(deps.config.APP_ORIGINS, `/requests/${input.requestNo}`) },
    occurredAt: ctx.now,
  });
  return row;
};

export const uploadAttachment = async (
  deps: AttachmentDeps,
  actor: AuthSession,
  requestNo: string,
  category: UploadCategory,
  upload: Upload,
  ctx: Ctx,
) => {
  const target = await deps.db.purchaseRequest.findUnique({
    where: { requestNo },
    select: { id: true, requesterId: true, status: true },
  });
  if (target?.requesterId !== actor.userId) throw new AppError('NOT_FOUND');
  if (target.status !== 'DRAFT' && target.status !== 'REJECTED') {
    throw new AppError(
      'STATE_CONFLICT',
      'Attachments can only change while the request is a draft or rejected.',
    );
  }
  const inspected = await inspectOrThrow(deps, upload);
  const { storageKey, sha256 } = await store(deps, upload, inspected.mime);
  return withTransaction(deps.db, async (tx) => {
    const request = await lockEditableRequest(tx, actor, target.id);
    const row = await insertAccepted(
      tx,
      deps,
      actor,
      {
        requestId: target.id,
        requestNo: request.request_no,
        category,
        upload,
        mime: inspected.mime,
        storageKey,
        sha256,
      },
      ctx,
    );
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'attachment.uploaded',
      entityType: 'attachment',
      entityId: row.id,
      changes: { requestId: target.id, category, sizeBytes: row.sizeBytes, sha256 },
      correlationId: ctx.correlationId,
      occurredAt: ctx.now,
    });
    return toAttachmentDto(row);
  });
};

/** Loads an ACTIVE request attachment of the actor's editable request, locking both. */
const lockActiveAttachment = async (tx: Tx, actor: AuthSession, attachmentId: string) => {
  const row = await tx.attachment.findUnique({ where: { id: attachmentId } });
  if (!row?.requestId) throw new AppError('NOT_FOUND');
  const request = await lockEditableRequest(tx, actor, row.requestId);
  await tx.$queryRaw`SELECT id FROM attachments WHERE id = ${attachmentId}::uuid FOR UPDATE`;
  const current = await tx.attachment.findUniqueOrThrow({ where: { id: attachmentId } });
  if (current.status !== 'ACTIVE') {
    throw new AppError('STATE_CONFLICT', 'The attachment was already voided or replaced.');
  }
  return { row: current, requestId: row.requestId, requestNo: request.request_no };
};

export const voidAttachment = async (
  db: Db,
  actor: AuthSession,
  attachmentId: string,
  reason: string,
  ctx: Ctx,
) =>
  withTransaction(db, async (tx) => {
    const { row } = await lockActiveAttachment(tx, actor, attachmentId);
    const updated = await tx.attachment.update({
      where: { id: row.id },
      data: { status: 'VOIDED', voidedById: actor.userId, voidedAt: ctx.now, voidReason: reason },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'attachment.voided',
      entityType: 'attachment',
      entityId: row.id,
      changes: { status: { from: 'ACTIVE', to: 'VOIDED' }, reason },
      correlationId: ctx.correlationId,
      occurredAt: ctx.now,
    });
    return toAttachmentDto(updated);
  });

export const replaceAttachment = async (
  deps: AttachmentDeps,
  actor: AuthSession,
  attachmentId: string,
  category: UploadCategory,
  upload: Upload,
  ctx: Ctx,
) => {
  const original = await deps.db.attachment.findUnique({
    where: { id: attachmentId },
    select: { requestId: true, request: { select: { requesterId: true } } },
  });
  if (!original?.requestId || original.request?.requesterId !== actor.userId) {
    throw new AppError('NOT_FOUND');
  }
  const inspected = await inspectOrThrow(deps, upload);
  const { storageKey, sha256 } = await store(deps, upload, inspected.mime);
  return withTransaction(deps.db, async (tx) => {
    const { row, requestId, requestNo } = await lockActiveAttachment(tx, actor, attachmentId);
    const replacement = await insertAccepted(
      tx,
      deps,
      actor,
      { requestId, requestNo, category, upload, mime: inspected.mime, storageKey, sha256 },
      ctx,
    );
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'attachment.uploaded',
      entityType: 'attachment',
      entityId: replacement.id,
      changes: {
        requestId,
        category,
        sizeBytes: replacement.sizeBytes,
        sha256,
        replaces: row.id,
      },
      correlationId: ctx.correlationId,
      occurredAt: ctx.now,
    });
    await tx.attachment.update({
      where: { id: row.id },
      data: { status: 'REPLACED', replacedById: replacement.id },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'attachment.replaced',
      entityType: 'attachment',
      entityId: row.id,
      changes: {
        status: { from: 'ACTIVE', to: 'REPLACED' },
        replacedBy: replacement.id,
        category,
        sha256,
      },
      correlationId: ctx.correlationId,
      occurredAt: ctx.now,
    });
    return toAttachmentDto(replacement);
  });
};
