// Related, duplicate and split request alerts (B1, §5.4; D-13, M-06, ND-05, CFG-08).
//
// The detection job looks at requests that entered approval recently (they have an approval cycle;
// the reference instant is the first submission) and compares each with the other submitted
// requests of the same project or supplier, using the F5 rule `detectReviewFindings` with the
// CFG-08 settings. Item-description similarity is measured in PostgreSQL with pg_trgm (T-16).
//
// A finding becomes a neutral review flag for the Finance Manager. It never blocks or changes the
// request. Flags are unique per (type, request, related request), so running the job again — or on
// two instances — creates nothing twice; the outbox event has a deterministic idempotency key.
import type { ReviewFlagDto } from '@naqsh/contracts';
import { ACTIVE_POLICY_VERSION, detectReviewFindings } from '@naqsh/policy';
import type { z } from 'zod';

import {
  AppError,
  appUrl,
  type AuthSession,
  type Config,
  type Db,
  enqueueEvent,
  eventRecipientsWithRoles,
  getSettings,
  type Logger,
  type Prisma,
  notifyUsers,
  withTransaction,
  writeAudit,
} from '../../core/index.js';

const SUBMITTED = ['PENDING_APPROVAL', 'APPROVED'] as const;

interface Candidate {
  id: string;
  requestNo: string;
  projectId: string;
  supplierId: string;
  totalAmount: string;
  referenceAt: string;
}

/** Submitted requests with the time of their first submission (cycle 1 start). */
const loadSubmitted = async (db: Db, where: object): Promise<Candidate[]> => {
  const rows = await db.purchaseRequest.findMany({
    where: { AND: [{ status: { in: [...SUBMITTED] } }, { cycles: { some: {} } }, where] },
    select: {
      id: true,
      requestNo: true,
      projectId: true,
      supplierId: true,
      totalAmount: true,
      cycles: { select: { startedAt: true }, orderBy: { cycleNo: 'asc' }, take: 1 },
    },
  });
  return rows.flatMap((row) => {
    const first = row.cycles[0];
    return first
      ? [
          {
            id: row.id,
            requestNo: row.requestNo,
            projectId: row.projectId,
            supplierId: row.supplierId,
            totalAmount: row.totalAmount.toFixed(2),
            referenceAt: first.startedAt.toISOString(),
          },
        ]
      : [];
  });
};

/** pg_trgm similarity of the concatenated item descriptions of `requestId` and each of `others`. */
const descriptionSimilarity = async (db: Db, requestId: string, others: readonly string[]) => {
  if (others.length === 0) return new Map<string, number>();
  const rows = await db.$queryRaw<{ id: string; score: number }[]>`
    WITH texts AS (
      SELECT request_id, string_agg(description, ' ' ORDER BY line_no) AS body
      FROM purchase_request_items
      WHERE request_id = ${requestId}::uuid OR request_id = ANY(${[...others]}::uuid[])
      GROUP BY request_id
    )
    SELECT o.request_id::text AS id, similarity(t.body, o.body)::float8 AS score
    FROM texts t JOIN texts o ON o.request_id <> t.request_id
    WHERE t.request_id = ${requestId}::uuid`;
  return new Map(rows.map((row) => [row.id, row.score]));
};

export interface DetectionDeps {
  readonly db: Db;
  readonly logger: Logger;
  readonly config: Pick<Config, 'APP_ORIGINS'>;
}

/** Runs detection for requests first submitted within the largest CFG-08 window. Idempotent. */
export const runReviewFlagDetection = async (deps: DetectionDeps, now: Date) => {
  const settings = await getSettings(
    deps.db,
    [
      'CFG-08.split_window_days',
      'CFG-08.duplicate_window_days',
      'CFG-08.duplicate_amount_tolerance_percent',
      'CFG-08.related_window_days',
      'CFG-08.related_similarity_threshold',
    ],
    deps.logger,
  );
  const maxWindowDays = Math.max(
    settings['CFG-08.split_window_days'],
    settings['CFG-08.duplicate_window_days'],
    settings['CFG-08.related_window_days'],
  );
  const since = new Date(now.getTime() - maxWindowDays * 86_400_000);
  const targets = await loadSubmitted(deps.db, {
    cycles: { some: { cycleNo: 1, startedAt: { gte: since } } },
  });

  let created = 0;
  for (const target of targets) {
    const others = (
      await loadSubmitted(deps.db, {
        id: { not: target.id },
        OR: [{ projectId: target.projectId }, { supplierId: target.supplierId }],
      })
    ).filter((other) => {
      // Each pair is judged once, from the later request (ties broken by id): A↔B is one flag.
      const gap = Date.parse(target.referenceAt) - Date.parse(other.referenceAt);
      const earlier = gap > 0 || (gap === 0 && other.id < target.id);
      return earlier && gap <= maxWindowDays * 86_400_000;
    });
    if (others.length === 0) continue;
    const sameSupplier = others.filter((o) => o.supplierId === target.supplierId).map((o) => o.id);
    const similarity = await descriptionSimilarity(deps.db, target.id, sameSupplier);
    const findings = detectReviewFindings({
      request: {
        id: target.id,
        projectId: target.projectId,
        supplierId: target.supplierId,
        totalAmount: target.totalAmount,
        referenceAt: target.referenceAt,
      },
      others: others.map((o) => ({
        id: o.id,
        projectId: o.projectId,
        supplierId: o.supplierId,
        totalAmount: o.totalAmount,
        referenceAt: o.referenceAt,
        descriptionSimilarity: similarity.get(o.id) ?? null,
      })),
      policy: ACTIVE_POLICY_VERSION,
      settings,
    });
    for (const finding of findings) {
      const related = others.find((o) => o.id === finding.relatedRequestId);
      if (!related) continue;
      created += await withTransaction(deps.db, async (tx) => {
        const inserted = await tx.reviewFlag.createMany({
          data: [
            {
              type: finding.type,
              requestId: finding.requestId,
              relatedRequestId: finding.relatedRequestId,
              indicators: finding.indicators as Prisma.InputJsonValue,
              score: finding.score,
              createdAt: now,
            },
          ],
          skipDuplicates: true,
        });
        if (inserted.count === 0) return 0;
        const recipients = await eventRecipientsWithRoles(tx, ['FINANCE_MANAGER'], 'reviewer');
        await enqueueEvent(tx, {
          type: 'review_flag.created',
          data: {
            flag_type: finding.type,
            request_no: target.requestNo,
            related_request_no: related.requestNo,
          },
          recipients,
          idempotencyKey: `review_flag.created:${finding.type}:${finding.requestId}:${finding.relatedRequestId}`,
          correlationId: `job_review_flags_${now.toISOString()}`,
          links: { primary: appUrl(deps.config.APP_ORIGINS, '/review-flags') },
          occurredAt: now,
        });
        await notifyUsers(
          tx,
          recipients.map((r) => r.user_id),
          {
            type: 'review_flag.created',
            title: `تنبيه مراجعة: ${target.requestNo} و${related.requestNo}`,
            link: '/review-flags',
            now,
          },
        );
        return 1;
      });
    }
  }
  return { targets: targets.length, created };
};

// ------------------------------------------------------------------------------------------------
// Finance review
// ------------------------------------------------------------------------------------------------

const INCLUDE = {
  request: { select: { requestNo: true } },
  relatedRequest: { select: { requestNo: true } },
} as const;

type FlagRow = Awaited<ReturnType<typeof loadFlag>>;
const loadFlag = (db: Db, id: string) =>
  db.reviewFlag.findUniqueOrThrow({ where: { id }, include: INCLUDE });

const toFlagDto = (row: FlagRow): z.input<typeof ReviewFlagDto> => ({
  id: row.id,
  type: row.type,
  requestNo: row.request.requestNo,
  relatedRequestNo: row.relatedRequest.requestNo,
  indicators: row.indicators as Record<string, unknown>,
  score: row.score,
  status: row.status,
  reviewNote: row.reviewNote,
  createdAt: row.createdAt.toISOString(),
});

export const listReviewFlags = async (
  db: Db,
  query: { page: number; pageSize: number; status?: 'OPEN' | 'NO_ISSUE' | 'FOLLOW_UP' | undefined },
) => {
  const where = query.status ? { status: query.status } : {};
  const [total, rows] = await Promise.all([
    db.reviewFlag.count({ where }),
    db.reviewFlag.findMany({
      where,
      include: INCLUDE,
      orderBy: [{ status: 'asc' }, { score: 'asc' }, { createdAt: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return { items: rows.map(toFlagDto), page: query.page, pageSize: query.pageSize, total };
};

/** "Reviewed, no issue" or "needs follow-up", always with a note; audited (§5.4). */
export const reviewFlag = async (
  db: Db,
  actor: AuthSession,
  flagId: string,
  decision: { status: 'NO_ISSUE' | 'FOLLOW_UP'; note: string },
  correlationId: string,
  now: Date,
) => {
  await withTransaction(db, async (tx) => {
    const updated = await tx.reviewFlag.updateMany({
      where: { id: flagId, status: 'OPEN' },
      data: {
        status: decision.status,
        reviewNote: decision.note,
        reviewedById: actor.userId,
        reviewedAt: now,
      },
    });
    if (updated.count !== 1) {
      const exists = await tx.reviewFlag.count({ where: { id: flagId } });
      throw new AppError(exists === 0 ? 'NOT_FOUND' : 'STATE_CONFLICT');
    }
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'review_flag.reviewed',
      entityType: 'review_flag',
      entityId: flagId,
      changes: { status: { from: 'OPEN', to: decision.status }, note: decision.note },
      correlationId,
      occurredAt: now,
    });
  });
  return toFlagDto(await loadFlag(db, flagId));
};
