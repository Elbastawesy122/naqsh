// §14.4 direct upload path on the Railway origin (T-05 fallback). Mounted by app.ts at /uploads/v1,
// BEFORE the origin-secret check (the browser calls Railway directly for this path only).
//
// - CORS only for APP_ORIGINS and only for these two routes; no credentials (no cookie is sent or
//   needed): the single-use X-Upload-Token header authorizes the call.
// - The token's session is re-loaded from the database (revoked/idle/disabled = refused), must be
//   MFA-complete and hold `requests.manage_own`; then the exact B2 upload/replace runs with it:
//   type allow-list, magic bytes, active content, CFG-03 size, project scope and ownership rules.
import { AttachmentDto, RequestNo, UploadAttachmentFields, Uuid } from '@naqsh/contracts';
import { type Request, type Response, Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

import {
  AppError,
  type AuthSession,
  can,
  type CoreDeps,
  getSetting,
  getSettings,
  loadSessionById,
  type ObjectStorage,
  parseOrThrow,
  requestContext,
} from '../../core/index.js';
import { type AttachmentDeps, replaceAttachment, uploadAttachment } from './attachments.service.js';
import { readUpload } from './multipart.js';
import { consumeUploadToken, UPLOAD_TOKEN_HEADER, type UploadOperation } from './upload-token.js';

export const DIRECT_UPLOAD_PREFIX = '/uploads/v1';

export const buildDirectUploadRouter = (core: CoreDeps, storage: ObjectStorage): Router => {
  const deps: AttachmentDeps = { db: core.db, storage, logger: core.logger, config: core.config };
  const allowed = new Set(core.config.APP_ORIGINS);
  const router = Router();

  router.use((req, res, next) => {
    const origin = req.get('origin');
    if (!origin || !allowed.has(origin)) {
      next(new AppError('FORBIDDEN'));
      return;
    }
    res.set({
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': `${UPLOAD_TOKEN_HEADER}, x-correlation-id`,
      'Access-Control-Max-Age': '600',
    });
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: 60,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(requestContext(req).clientIp),
      handler: (_req, _res, next) => {
        next(new AppError('RATE_LIMITED'));
      },
    }),
  );

  const authorize = async (req: Request, op: UploadOperation, target: string, now: Date) => {
    const claims = consumeUploadToken(
      core.config.AUTH_SECRET,
      req.get(UPLOAD_TOKEN_HEADER),
      op,
      target,
      now,
    );
    const timeouts = await getSettings(
      core.db,
      ['CFG-09.inactivity_minutes', 'CFG-09.reauth_window_minutes'],
      core.logger,
    );
    const session: AuthSession | undefined = await loadSessionById(
      core.db,
      claims.sid,
      {
        idleMinutes: timeouts['CFG-09.inactivity_minutes'],
        reauthMinutes: timeouts['CFG-09.reauth_window_minutes'],
      },
      now,
    );
    if (!session?.mfaVerified || session.userId !== claims.uid) {
      throw new AppError('UNAUTHENTICATED');
    }
    if (!can(session.roles, 'requests.manage_own')) throw new AppError('FORBIDDEN');
    requestContext(req).session = session;
    return session;
  };
  const readFile = async (req: Request) => {
    const maxBytes = await getSetting(core.db, 'CFG-03.max_file_size_bytes', core.logger);
    const upload = await readUpload(req, maxBytes);
    const { category } = parseOrThrow(UploadAttachmentFields, upload.fields);
    return { upload, category };
  };
  const ctxOf = (req: Request, now: Date) => ({
    correlationId: requestContext(req).correlationId,
    now,
  });

  router.post('/requests/:requestNo/attachments', async (req: Request, res: Response) => {
    const now = core.now();
    const requestNo = parseOrThrow(RequestNo, req.params['requestNo']);
    const session = await authorize(req, 'upload', requestNo, now);
    const { upload, category } = await readFile(req);
    const created = await uploadAttachment(
      deps,
      session,
      requestNo,
      category,
      upload,
      ctxOf(req, now),
    );
    res.status(201).json(AttachmentDto.parse(created));
  });
  router.post('/attachments/:attachmentId/replace', async (req: Request, res: Response) => {
    const now = core.now();
    const attachmentId = parseOrThrow(Uuid, req.params['attachmentId']);
    const session = await authorize(req, 'replace', attachmentId, now);
    const { upload, category } = await readFile(req);
    const created = await replaceAttachment(
      deps,
      session,
      attachmentId,
      category,
      upload,
      ctxOf(req, now),
    );
    res.status(201).json(AttachmentDto.parse(created));
  });
  router.use((_req, _res, next) => {
    next(new AppError('NOT_FOUND'));
  });
  return router;
};
