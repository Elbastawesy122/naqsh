// D2 import (§20.1, D-54). Two steps:
//  1. planImport (pure): read the workbook, keep each row whole (`raw`), normalize the amount next to
//     the original, compute the neutral flags, reconcile with EX-10 (299 rows, 8,711,339.82 SAR).
//  2. applyImport: only when the plan reconciles. One transaction: the batch with its report, every
//     row (ON CONFLICT on row_hash: a rerun never duplicates), and one audit entry. A file already
//     imported (same SHA-256) is a no-op.
// No policy evaluation of historical requests (ND-31), no approval cycles rebuilt, nothing editable
// afterwards (the app role has no UPDATE/DELETE on these tables).
import { createHash } from 'node:crypto';

import type { LegacyFlag as LegacyFlagSchema } from '@naqsh/contracts';
import type { z } from 'zod';

import {
  canonicalJson,
  type Db,
  type Prisma,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import { EX10 } from './ex10.js';
import { excelSerialToDate, halalasToMoney, matchKey, normalizeAmount } from './normalize.js';
import { readWorkbook, type Workbook } from './workbook.js';

export interface PlannedRow {
  readonly sourceRowNo: number;
  readonly rowHash: string;
  readonly legacyRequestNo: string | null;
  readonly raw: Record<string, string>;
  readonly originalAmountText: string | null;
  readonly normalizedAmount: string | null;
  readonly normalizationNote: string | null;
  readonly flags: LegacyFlag[];
  readonly date: string | null;
  readonly keys: { requester: string; project: string; supplier: string; quantity: string };
  readonly halalas: bigint | null;
}

export interface ImportReport {
  readonly sourceFileName: string;
  readonly sourceSha256: string;
  readonly sheetName: string;
  readonly rowCount: number;
  readonly expectedRows: number;
  readonly totalAmount: string;
  readonly expectedTotal: string;
  readonly reconciled: boolean;
  readonly problems: string[];
  readonly amountForms: Record<string, number>;
  /** k / ألف shorthand rows: the source figure itself is rounded (the exact amount is unknown). */
  readonly approximateAmounts: { requestNo: string | null; original: string; normalized: string }[];
  readonly roundedAmounts: { requestNo: string | null; original: string; normalized: string }[];
  readonly unreadableAmounts: { requestNo: string | null; original: string }[];
  readonly duplicatePairs: [string | null, string | null][];
  readonly flagCounts: Record<LegacyFlag, number>;
  readonly flaggedRequests: Record<LegacyFlag, (string | null)[]>;
}

export interface ImportPlan {
  readonly rows: PlannedRow[];
  readonly report: ImportReport;
}

type LegacyFlag = z.infer<typeof LegacyFlagSchema>;

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** The facts an import is reconciled against (EX10 in production; tests pass their own). */
export interface ImportSpec {
  readonly sheetName: string;
  readonly headers: Readonly<
    Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K', string>
  >;
  readonly expectedRows: number;
  readonly expectedTotal: string;
  readonly sha256: string | null;
  readonly approvalEvidenceIncomplete: readonly string[];
  readonly delegationWindow: {
    readonly from: string;
    readonly to: string;
    readonly approver: RegExp;
  };
  readonly identityAlias: RegExp;
}

export const planImport = (
  buf: Buffer,
  sourceFileName: string,
  spec: ImportSpec = EX10,
): ImportPlan => planFromWorkbook(readWorkbook(buf), sha256(buf), sourceFileName, spec);

export const planFromWorkbook = (
  book: Workbook,
  sourceSha256: string,
  sourceFileName: string,
  spec: ImportSpec = EX10,
): ImportPlan => {
  const problems: string[] = [];
  if (spec.sha256 !== null && sourceSha256 !== spec.sha256)
    problems.push('الملف ليس ملف EX-10 المعتمد (SHA-256 مختلف).');
  if (matchKey(book.sheetName) !== matchKey(spec.sheetName)) {
    problems.push(`اسم الورقة "${book.sheetName}" غير المتوقع.`);
  }
  const [header, ...body] = book.rows;
  const columns = Object.entries(spec.headers);
  for (const [col, name] of columns) {
    if (matchKey(header?.cells[col]?.text) !== matchKey(name)) {
      problems.push(`العمود ${col} ليس "${name}".`);
    }
  }

  const forms: Record<string, number> = {};
  const approximate: ImportReport['approximateAmounts'] = [];
  const rounded: ImportReport['roundedAmounts'] = [];
  const unreadable: ImportReport['unreadableAmounts'] = [];
  const rows: PlannedRow[] = body
    .filter((row) => columns.some(([col]) => (row.cells[col]?.text ?? '').trim() !== ''))
    .map((row) => {
      const raw = Object.fromEntries(
        columns.map(([col, name]) => [name, row.cells[col]?.text ?? '']),
      );
      const amountCell = row.cells['G'];
      const requestNo = (row.cells['A']?.text ?? '').trim() || null;
      const amount = amountCell ? normalizeAmount(amountCell.text, amountCell.type) : null;
      forms[amount?.form ?? 'EMPTY'] = (forms[amount?.form ?? 'EMPTY'] ?? 0) + 1;
      const normalized = amount?.halalas != null ? halalasToMoney(amount.halalas) : null;
      if (amount?.approximate && normalized) {
        approximate.push({ requestNo, original: amountCell?.text ?? '', normalized });
      }
      if (amount?.form === 'NUMBER' && amount.note && normalized) {
        rounded.push({ requestNo, original: amountCell?.text ?? '', normalized });
      }
      if (amount?.halalas == null) {
        unreadable.push({ requestNo, original: amountCell?.text ?? '' });
      }
      return {
        sourceRowNo: row.rowNo,
        rowHash: sha256(canonicalJson({ source: 'EX-10', raw })),
        legacyRequestNo: requestNo,
        raw,
        originalAmountText: amountCell?.text ?? null,
        normalizedAmount: normalized,
        normalizationNote: amount?.note ?? null,
        flags: [],
        date: excelSerialToDate(row.cells['B']?.text ?? ''),
        keys: {
          requester: matchKey(row.cells['C']?.text),
          project: matchKey(row.cells['D']?.text),
          supplier: matchKey(row.cells['H']?.text),
          quantity: matchKey(row.cells['F']?.text),
        },
        halalas: amount?.halalas ?? null,
      };
    });

  // Neutral flags (§20.1): labels for review, never judgments.
  const flagged: Record<LegacyFlag, Set<number>> = {
    DUPLICATE_CANDIDATE: new Set(),
    APPROVAL_EVIDENCE_INCOMPLETE: new Set(),
    IDENTITY_UNVERIFIED: new Set(),
    DELEGATION_DOC_NEEDED: new Set(),
  };
  const pairs: [string | null, string | null][] = [];
  const dayOf = (d: string | null) => (d ? Date.parse(`${d}T00:00:00Z`) / 86_400_000 : NaN);
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      const a = rows[i];
      const b = rows[j];
      if (!a || !b || a.halalas === null || a.halalas !== b.halalas) continue;
      const same =
        a.keys.requester === b.keys.requester &&
        a.keys.project === b.keys.project &&
        a.keys.supplier === b.keys.supplier &&
        a.keys.quantity === b.keys.quantity &&
        Math.abs(dayOf(a.date) - dayOf(b.date)) <= 1;
      if (same) {
        flagged.DUPLICATE_CANDIDATE.add(i).add(j);
        pairs.push([a.legacyRequestNo, b.legacyRequestNo]);
      }
    }
  }
  rows.forEach((row, index) => {
    const approver = row.raw[spec.headers.I] ?? '';
    if (row.legacyRequestNo && spec.approvalEvidenceIncomplete.includes(row.legacyRequestNo)) {
      flagged.APPROVAL_EVIDENCE_INCOMPLETE.add(index);
    }
    if (spec.identityAlias.test(approver)) flagged.IDENTITY_UNVERIFIED.add(index);
    if (
      spec.delegationWindow.approver.test(approver) &&
      row.date !== null &&
      row.date >= spec.delegationWindow.from &&
      row.date <= spec.delegationWindow.to
    ) {
      flagged.DELEGATION_DOC_NEEDED.add(index);
    }
  });
  const flagNames = Object.keys(flagged) as LegacyFlag[];
  const withFlags = rows.map((row, index) => ({
    ...row,
    flags: flagNames.filter((f) => flagged[f].has(index)),
  }));

  const total = rows.reduce((sum, r) => sum + (r.halalas ?? 0n), 0n);
  const totalAmount = halalasToMoney(total);
  if (rows.length !== spec.expectedRows) {
    problems.push(`عدد الطلبات ${String(rows.length)} لا يطابق ${String(spec.expectedRows)}.`);
  }
  if (totalAmount !== spec.expectedTotal) {
    problems.push(`الإجمالي ${totalAmount} لا يطابق ${spec.expectedTotal}.`);
  }
  if (unreadable.length > 0) problems.push(`${String(unreadable.length)} مبالغ تعذّرت قراءتها.`);

  return {
    rows: withFlags,
    report: {
      sourceFileName,
      sourceSha256,
      sheetName: book.sheetName,
      rowCount: rows.length,
      expectedRows: spec.expectedRows,
      totalAmount,
      expectedTotal: spec.expectedTotal,
      reconciled: problems.length === 0,
      problems,
      amountForms: forms,
      approximateAmounts: approximate,
      roundedAmounts: rounded,
      unreadableAmounts: unreadable,
      duplicatePairs: pairs,
      flagCounts: Object.fromEntries(flagNames.map((f) => [f, flagged[f].size])) as Record<
        LegacyFlag,
        number
      >,
      flaggedRequests: Object.fromEntries(
        flagNames.map((f) => [
          f,
          withFlags.filter((r) => r.flags.includes(f)).map((r) => r.legacyRequestNo),
        ]),
      ) as Record<LegacyFlag, (string | null)[]>,
    },
  };
};

export type ApplyResult =
  | { status: 'refused'; problems: string[] }
  | { status: 'already_imported'; batchId: string }
  | {
      status: 'imported';
      batchId: string;
      inserted: number;
      skippedExisting: number;
      linkedProjects: number;
      linkedSuppliers: number;
    };

/** Writes a reconciled plan. Links projects/suppliers only on one exact (normalized) name match. */
export const applyImport = async (
  db: Db,
  plan: ImportPlan,
  options: { importedById?: string | null; correlationId: string; now: Date },
): Promise<ApplyResult> => {
  if (!plan.report.reconciled) return { status: 'refused', problems: plan.report.problems };
  const existing = await db.importBatch.findUnique({
    where: { sourceSha256: plan.report.sourceSha256 },
    select: { id: true },
  });
  if (existing) return { status: 'already_imported', batchId: existing.id };

  const unique = (list: { name: string; id: string }[]) => {
    const byKey = new Map<string, string | null>();
    for (const item of list) {
      const key = matchKey(item.name);
      byKey.set(key, byKey.has(key) ? null : item.id);
    }
    return byKey;
  };
  const projects = unique(await db.project.findMany({ select: { id: true, name: true } }));
  const suppliers = unique(await db.supplier.findMany({ select: { id: true, name: true } }));

  return withTransaction(db, async (tx) => {
    const batch = await tx.importBatch.create({
      data: {
        sourceFileName: plan.report.sourceFileName,
        sourceSha256: plan.report.sourceSha256,
        rowCount: plan.report.rowCount,
        totalAmount: plan.report.totalAmount,
        report: plan.report as unknown as Prisma.InputJsonValue,
        importedById: options.importedById ?? null,
        importedAt: options.now,
      },
      select: { id: true },
    });
    let linkedProjects = 0;
    let linkedSuppliers = 0;
    const data = plan.rows.map((row) => {
      const projectId = projects.get(row.keys.project) ?? null;
      const supplierId = suppliers.get(row.keys.supplier) ?? null;
      if (projectId) linkedProjects += 1;
      if (supplierId) linkedSuppliers += 1;
      return {
        importBatchId: batch.id,
        sourceRowNo: row.sourceRowNo,
        rowHash: row.rowHash,
        legacyRequestNo: row.legacyRequestNo,
        raw: row.raw,
        originalAmountText: row.originalAmountText,
        normalizedAmount: row.normalizedAmount,
        normalizationNote: row.normalizationNote,
        projectId,
        supplierId,
        flags: row.flags,
        verificationStatus:
          row.flags.length > 0 ? ('NEEDS_REVIEW' as const) : ('UNVERIFIED' as const),
        createdAt: options.now,
      };
    });
    const { count } = await tx.legacyPurchaseRequest.createMany({ data, skipDuplicates: true });
    await writeAudit(tx, {
      actor: options.importedById
        ? { type: 'PRINCIPAL', userId: options.importedById }
        : { type: 'SYSTEM' },
      action: 'legacy.imported',
      entityType: 'import_batch',
      entityId: batch.id,
      changes: {
        source_sha256: plan.report.sourceSha256,
        rows: plan.report.rowCount,
        inserted: count,
        total_amount: plan.report.totalAmount,
        flags: plan.report.flagCounts,
      },
      correlationId: options.correlationId,
      occurredAt: options.now,
    });
    return {
      status: 'imported',
      batchId: batch.id,
      inserted: count,
      skippedExisting: plan.rows.length - count,
      linkedProjects,
      linkedSuppliers,
    };
  });
};
