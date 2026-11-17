// D2 read-only screens (§20.1, §20.2, ND-27, ND-28). Access comes from the catalog: legacy.read for
// Finance Manager, CEO, Deputy CEO, Senior Management and Auditor; notes by the Auditor only.
// Nothing here edits a historical record: notes are added, never changed (no UPDATE privilege).
// WhatsApp evidence (message reference + short excerpt) is accepted only once EX-12 (legal review)
// is cleared: LEGACY_EVIDENCE_ENABLED=true. Plain review notes work regardless.
import type { AddLegacyReviewNoteRequest } from '@naqsh/contracts';
import { LegacyFlag, LegacyRequestDto, LegacyVerificationStatus, Uuid } from '@naqsh/contracts';
import { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type CoreDeps,
  type HandlerArgs,
  parseOrThrow,
  type Prisma,
  type RouteImplementation,
  withTransaction,
  writeAudit,
} from '../../core/index.js';

/** ND-28 default excerpt length. */
export const LEGACY_EXCERPT_MAX = 500;

const ListQuery = z.strictObject({
  flag: LegacyFlag.optional(),
  status: LegacyVerificationStatus.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};

type Row = Prisma.LegacyPurchaseRequestGetPayload<object>;
const toDto = (r: Row) =>
  LegacyRequestDto.parse({
    id: r.id,
    legacyRequestNo: r.legacyRequestNo,
    sourceRowNo: r.sourceRowNo,
    raw: r.raw,
    originalAmountText: r.originalAmountText,
    normalizedAmount: r.normalizedAmount?.toFixed(2) ?? null,
    normalizationNote: r.normalizationNote,
    flags: r.flags,
    verificationStatus: r.verificationStatus,
  });

export const createLegacyRoutes = (
  core: Pick<CoreDeps, 'db' | 'logger' | 'config'>,
): readonly RouteImplementation[] => {
  const { db } = core;
  return [
    {
      method: 'GET',
      path: '/api/legacy/requests',
      handler: async (args) => {
        const q = parseOrThrow(ListQuery, args.req.query);
        const where: Prisma.LegacyPurchaseRequestWhereInput = {
          ...(q.flag ? { flags: { has: q.flag } } : {}),
          ...(q.status ? { verificationStatus: q.status } : {}),
          ...(q.q ? { legacyRequestNo: { contains: q.q, mode: 'insensitive' } } : {}),
        };
        const [rows, total, batch] = await Promise.all([
          db.legacyPurchaseRequest.findMany({
            where,
            orderBy: [{ sourceRowNo: 'asc' }, { id: 'asc' }],
            skip: q.offset,
            take: q.limit,
          }),
          db.legacyPurchaseRequest.count({ where }),
          db.importBatch.findFirst({
            orderBy: { importedAt: 'desc' },
            select: {
              id: true,
              sourceFileName: true,
              sourceSha256: true,
              rowCount: true,
              totalAmount: true,
              importedAt: true,
            },
          }),
        ]);
        args.res.json({
          items: rows.map(toDto),
          total,
          batch: batch
            ? {
                ...batch,
                totalAmount: batch.totalAmount?.toFixed(2) ?? null,
                importedAt: batch.importedAt.toISOString(),
              }
            : null,
        });
      },
    },
    {
      method: 'GET',
      path: '/api/legacy/requests/{legacyRequestId}',
      handler: async (args) => {
        const id = parseOrThrow(Uuid, args.req.params['legacyRequestId']);
        const row = await db.legacyPurchaseRequest.findUnique({
          where: { id },
          include: {
            reviewNotes: {
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              include: { author: { select: { fullName: true } } },
            },
          },
        });
        if (!row) throw new AppError('NOT_FOUND');
        args.res.json({
          request: toDto(row),
          notes: row.reviewNotes.map((n) => ({
            id: n.id,
            note: n.note,
            authorName: n.author.fullName,
            verificationStatus: n.verificationStatus,
            evidenceRef: n.evidenceRef,
            excerpt: n.excerpt,
            createdAt: n.createdAt.toISOString(),
          })),
          evidenceEnabled: core.config.LEGACY_EVIDENCE_ENABLED,
        });
      },
    },
    {
      method: 'POST',
      path: '/api/legacy/requests/{legacyRequestId}/notes',
      handler: async (args) => {
        const id = parseOrThrow(Uuid, args.req.params['legacyRequestId']);
        const body = args.body as z.output<typeof AddLegacyReviewNoteRequest>;
        const actor = actorOf(args);
        const hasEvidence = body.evidenceRef !== undefined || (body.excerpt ?? '') !== '';
        if (hasEvidence && !core.config.LEGACY_EVIDENCE_ENABLED) {
          throw new AppError('RULE_VIOLATION', 'WhatsApp evidence is disabled until EX-12.', [
            {
              path: 'excerpt',
              message: 'إدخال مقتطفات واتساب معطّل حتى اكتمال المراجعة القانونية (EX-12).',
            },
          ]);
        }
        if ((body.excerpt ?? '').length > LEGACY_EXCERPT_MAX) {
          throw new AppError('VALIDATION_FAILED', 'Excerpt too long.', [
            { path: 'excerpt', message: `المقتطف لا يتجاوز ${String(LEGACY_EXCERPT_MAX)} حرف.` },
          ]);
        }
        const note = await withTransaction(db, async (tx) => {
          const exists = await tx.legacyPurchaseRequest.findUnique({
            where: { id },
            select: { id: true },
          });
          if (!exists) throw new AppError('NOT_FOUND');
          const created = await tx.legacyReviewNote.create({
            data: {
              legacyRequestId: id,
              authorId: actor.userId,
              note: body.note,
              verificationStatus: body.verificationStatus ?? null,
              evidenceRef: body.evidenceRef ?? undefined,
              excerpt: (body.excerpt ?? '') === '' ? null : body.excerpt,
              createdAt: args.now,
            },
          });
          await writeAudit(tx, {
            actor: { type: 'PRINCIPAL', userId: actor.userId },
            action: 'legacy.review_note_added',
            entityType: 'legacy_purchase_request',
            entityId: id,
            changes: {
              note_id: created.id,
              verification_status: body.verificationStatus ?? null,
              with_evidence: hasEvidence,
            },
            correlationId: args.context.correlationId,
            occurredAt: args.now,
          });
          return created;
        });
        args.res.status(201).json({ id: note.id, createdAt: note.createdAt.toISOString() });
      },
    },
  ];
};
