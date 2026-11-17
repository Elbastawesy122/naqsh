// B2 endpoints: list, upload, download, void, replace. Uploads are multipart (the catalog marks
// them `multipart`, so the registry leaves the body to this module); the text fields are checked
// with the catalog contract `UploadAttachmentFields`.
import {
  AttachmentDto,
  RequestNo,
  UploadTokenResponse,
  UploadAttachmentFields,
  Uuid,
  type VoidAttachmentRequest,
} from '@naqsh/contracts';
import { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type CoreDeps,
  getSetting,
  type HandlerArgs,
  type ObjectStorage,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import {
  type AttachmentDeps,
  downloadAttachment,
  listAttachments,
  replaceAttachment,
  uploadAttachment,
  voidAttachment,
} from './attachments.service.js';
import { readUpload } from './multipart.js';
import { issueUploadToken } from './upload-token.js';

const AttachmentList = z.strictObject({ items: z.array(AttachmentDto) });

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};
const idOf = (args: HandlerArgs) => parseOrThrow(Uuid, args.req.params['attachmentId']);
const ctxOf = (args: HandlerArgs) => ({ correlationId: args.context.correlationId, now: args.now });

const readFileUpload = async (deps: AttachmentDeps, args: HandlerArgs) => {
  const maxBytes = await getSetting(deps.db, 'CFG-03.max_file_size_bytes', deps.logger);
  const upload = await readUpload(args.req, maxBytes);
  const { category } = parseOrThrow(UploadAttachmentFields, upload.fields);
  return { upload, category };
};

/** RFC 6266 filename for any (Arabic) name, plus an ASCII fallback. */
const contentDisposition = (name: string) => {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

const sendUploadToken = (
  args: HandlerArgs,
  op: 'upload' | 'replace',
  target: string,
  path: string,
) => {
  const session = actorOf(args);
  const { token, expiresAt } = issueUploadToken(
    args.deps.config.AUTH_SECRET,
    { sid: session.sessionId, uid: session.userId, op, target },
    args.now,
  );
  const origin = args.deps.config.UPLOAD_PUBLIC_ORIGIN;
  args.res.set('Cache-Control', 'no-store').json(
    UploadTokenResponse.parse({
      token,
      uploadUrl: origin ? `${origin}/uploads/v1${path}` : null,
      expiresAt: expiresAt.toISOString(),
    }),
  );
};

export const createAttachmentRoutes = (
  core: Pick<CoreDeps, 'db' | 'logger' | 'config'>,
  storage: ObjectStorage,
): readonly RouteImplementation[] => {
  const deps: AttachmentDeps = { db: core.db, storage, logger: core.logger, config: core.config };
  return [
    {
      method: 'GET',
      path: '/api/requests/{requestNo}/attachments',
      handler: async (args) => {
        const requestNo = parseOrThrow(RequestNo, args.req.params['requestNo']);
        const items = await listAttachments(deps.db, actorOf(args), requestNo);
        args.res.json(AttachmentList.parse({ items }));
      },
    },
    {
      method: 'POST',
      path: '/api/requests/{requestNo}/attachments',
      handler: async (args) => {
        const requestNo = parseOrThrow(RequestNo, args.req.params['requestNo']);
        const actor = actorOf(args);
        const { upload, category } = await readFileUpload(deps, args);
        const created = await uploadAttachment(
          deps,
          actor,
          requestNo,
          category,
          upload,
          ctxOf(args),
        );
        args.res.status(201).json(AttachmentDto.parse(created));
      },
    },
    // §14.4 fallback (T-05): single-use tokens for the direct upload path on the Railway origin.
    {
      method: 'POST',
      path: '/api/requests/{requestNo}/attachments/upload-token',
      handler: (args) => {
        const requestNo = parseOrThrow(RequestNo, args.req.params['requestNo']);
        sendUploadToken(args, 'upload', requestNo, `/requests/${requestNo}/attachments`);
        return Promise.resolve();
      },
    },
    {
      method: 'POST',
      path: '/api/attachments/{attachmentId}/upload-token',
      handler: (args) => {
        const attachmentId = idOf(args);
        sendUploadToken(args, 'replace', attachmentId, `/attachments/${attachmentId}/replace`);
        return Promise.resolve();
      },
    },
    {
      method: 'GET',
      path: '/api/attachments/{attachmentId}/download',
      handler: async (args) => {
        const file = await downloadAttachment(
          deps,
          actorOf(args),
          idOf(args),
          args.context.correlationId,
          args.now,
        );
        args.res
          .status(200)
          .set({
            'Content-Type': file.mime,
            'Content-Length': String(file.bytes.length),
            'Content-Disposition': contentDisposition(file.name),
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
            'Content-Security-Policy': "default-src 'none'; sandbox",
          })
          .end(file.bytes);
      },
    },
    {
      method: 'POST',
      path: '/api/attachments/{attachmentId}/void',
      handler: async (args) => {
        const body = args.body as z.output<typeof VoidAttachmentRequest>;
        const voided = await voidAttachment(
          deps.db,
          actorOf(args),
          idOf(args),
          body.reason,
          ctxOf(args),
        );
        args.res.json(AttachmentDto.parse(voided));
      },
    },
    {
      method: 'POST',
      path: '/api/attachments/{attachmentId}/replace',
      handler: async (args) => {
        const actor = actorOf(args);
        const attachmentId = idOf(args);
        const { upload, category } = await readFileUpload(deps, args);
        const created = await replaceAttachment(
          deps,
          actor,
          attachmentId,
          category,
          upload,
          ctxOf(args),
        );
        args.res.status(201).json(AttachmentDto.parse(created));
      },
    },
  ];
};
