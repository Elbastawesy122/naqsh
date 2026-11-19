// Related, duplicate and split request detection (§5.4; D-13, M-06, ND-05, CFG-08).
//
// The system never rejects or accuses: a finding becomes a neutral review flag for the Finance
// Manager and never stops the request. Every finding carries its evidence (requests, dates, amounts,
// similarity) so the flag is explainable.
//
// | Indicator          | Initial criterion (CFG-08)                                                  | Score  |
// | POSSIBLE_SPLIT     | ≥ 2 requests, same project and supplier, within 14 days, each under a      | HIGH   |
// |                    | matrix threshold, together reaching that threshold                          |        |
// | POSSIBLE_DUPLICATE | same supplier and project, amounts differ by < 1 %, within 7 days          | HIGH   |
// | POSSIBLE_RELATED   | same supplier, within 30 days, item-description similarity ≥ 0.6           | MEDIUM |
// | same project and supplier only | — : never a flag on its own                                     | —      |
//
// Item-description similarity is measured by the caller with pg_trgm (T-16 verified available, so
// the ND-33 fallback is not needed) and passed in; this rule applies the threshold and window.
import { IsoDateTime, Money, Uuid } from '@naqsh/contracts';
import type { ReviewFlagScore, ReviewFlagType } from '@naqsh/contracts';

import { z } from 'zod';

import { DAY_MS } from './calendar.js';
import { parseInput } from './errors.js';
import { fromHalalas, toHalalas } from './money.js';
import { PolicyVersionSchema } from './policy-version.js';
import { settingsSlice } from './settings.js';
import { compareStrings } from './util.js';

type FlagType = z.infer<typeof ReviewFlagType>;
type FlagScore = z.infer<typeof ReviewFlagScore>;

/** Fixed by ND-05; the criteria are configurable (CFG-08), the scores are not. */
export const REVIEW_FLAG_SCORES: Readonly<Record<FlagType, FlagScore>> = Object.freeze({
  POSSIBLE_SPLIT: 'HIGH',
  POSSIBLE_DUPLICATE: 'HIGH',
  POSSIBLE_RELATED: 'MEDIUM',
});

const RequestFacts = z.strictObject({
  id: Uuid,
  projectId: Uuid,
  supplierId: Uuid,
  /** VAT-inclusive total. */
  totalAmount: Money,
  /** The instant the windows are measured from (chosen by B1, e.g. submission time). */
  referenceAt: IsoDateTime,
});

const DetectionInput = z.strictObject({
  request: RequestFacts,
  /** Requests to compare with (the caller selects which statuses are relevant). */
  others: z.array(
    RequestFacts.extend({
      /** Similarity (0–1) of item descriptions with `request`; null when not measured. */
      descriptionSimilarity: z.number().min(0).max(1).nullable(),
    }),
  ),
  policy: PolicyVersionSchema,
  settings: settingsSlice(
    'CFG-08.split_window_days',
    'CFG-08.duplicate_window_days',
    'CFG-08.duplicate_amount_tolerance_percent',
    'CFG-08.related_window_days',
    'CFG-08.related_similarity_threshold',
  ),
});
export type ReviewDetectionInput = z.input<typeof DetectionInput>;

interface EvidenceRequest {
  requestId: string;
  totalAmount: string;
  referenceAt: string;
}

export interface ReviewFinding {
  type: FlagType;
  score: FlagScore;
  requestId: string;
  relatedRequestId: string;
  /** Neutral, explainable evidence stored in review_flags.indicators. */
  indicators: Record<string, unknown>;
}

const TYPE_ORDER: readonly FlagType[] = [
  'POSSIBLE_SPLIT',
  'POSSIBLE_DUPLICATE',
  'POSSIBLE_RELATED',
];

export function detectReviewFindings(input: ReviewDetectionInput): ReviewFinding[] {
  const { request, others, policy, settings } = parseInput(
    'detectReviewFindings',
    DetectionInput,
    input,
  );
  const at = Date.parse(request.referenceAt);
  const amount = toHalalas(request.totalAmount);
  const within = (o: { referenceAt: string }, days: number) =>
    Math.abs(Date.parse(o.referenceAt) - at) <= days * DAY_MS;
  const evidence = (r: z.output<typeof RequestFacts>): EvidenceRequest => ({
    requestId: r.id,
    totalAmount: r.totalAmount,
    referenceAt: r.referenceAt,
  });

  const candidates = others.filter((o) => o.id !== request.id);
  const sameProjectAndSupplier = candidates.filter(
    (o) => o.projectId === request.projectId && o.supplierId === request.supplierId,
  );
  const findings: ReviewFinding[] = [];
  const add = (type: FlagType, relatedRequestId: string, indicators: Record<string, unknown>) =>
    findings.push({
      type,
      score: REVIEW_FLAG_SCORES[type],
      requestId: request.id,
      relatedRequestId,
      indicators,
    });

  // POSSIBLE_SPLIT: for each matrix threshold the request is under.
  const splitWindow = settings['CFG-08.split_window_days'];
  const crossingsByRelated = new Map<string, unknown[]>();
  const thresholds = [policy.thresholds.financeFrom, policy.thresholds.ceoFrom];
  // v2.1: the joint CEO + Deputy CEO tier is a matrix threshold too.
  if (policy.thresholds.jointExecutiveFrom) thresholds.push(policy.thresholds.jointExecutiveFrom);
  for (const threshold of thresholds) {
    const limit = toHalalas(threshold);
    if (amount >= limit) continue;
    const group = sameProjectAndSupplier
      .filter((o) => within(o, splitWindow) && toHalalas(o.totalAmount) < limit)
      .sort((a, b) => compareStrings(a.id, b.id));
    const total = group.reduce((sum, o) => sum + toHalalas(o.totalAmount), amount);
    // "Together reaching that threshold": a total at the threshold would itself need that approval.
    if (total < limit) continue;
    const crossing = {
      threshold,
      groupTotal: fromHalalas(total),
      requests: [evidence(request), ...group.map(evidence)],
    };
    for (const o of group)
      crossingsByRelated.set(o.id, [...(crossingsByRelated.get(o.id) ?? []), crossing]);
  }
  for (const [relatedId, crossings] of crossingsByRelated) {
    add('POSSIBLE_SPLIT', relatedId, { windowDays: splitWindow, crossings });
  }

  // POSSIBLE_DUPLICATE: |a − b| < tolerance × max(a, b), compared exactly in basis points.
  const dupWindow = settings['CFG-08.duplicate_window_days'];
  const tolerancePercent = settings['CFG-08.duplicate_amount_tolerance_percent'];
  const toleranceBp = BigInt(Math.round(tolerancePercent * 100));
  for (const o of sameProjectAndSupplier) {
    const other = toHalalas(o.totalAmount);
    const diff = amount > other ? amount - other : other - amount;
    const larger = amount > other ? amount : other;
    if (!within(o, dupWindow) || diff * 10000n >= toleranceBp * larger) continue;
    add('POSSIBLE_DUPLICATE', o.id, {
      windowDays: dupWindow,
      tolerancePercent,
      amountDifference: fromHalalas(diff),
      requests: [evidence(request), evidence(o)],
    });
  }

  // POSSIBLE_RELATED: same supplier (any project), similar item descriptions.
  const relWindow = settings['CFG-08.related_window_days'];
  const minSimilarity = settings['CFG-08.related_similarity_threshold'];
  for (const o of candidates) {
    if (o.supplierId !== request.supplierId || !within(o, relWindow)) continue;
    if (o.descriptionSimilarity === null || o.descriptionSimilarity < minSimilarity) continue;
    add('POSSIBLE_RELATED', o.id, {
      windowDays: relWindow,
      similarityThreshold: minSimilarity,
      similarity: o.descriptionSimilarity,
      sameProject: o.projectId === request.projectId,
      requests: [evidence(request), evidence(o)],
    });
  }

  return findings.sort(
    (a, b) =>
      TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) ||
      compareStrings(a.relatedRequestId, b.relatedRequestId),
  );
}
