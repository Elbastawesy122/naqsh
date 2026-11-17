// Reports and executive dashboard (E2; §8.2 reports rows, D-21, D-57, ND-38).
//
// - Figures cover submitted requests only (drafts are private to their requester, §6.1) created in
//   the optional [from, to] window, within the reader's `reports.read` scope: PM → its projects;
//   Finance, CEO, Deputy, Senior Management, Auditor → all; Admin → "operational" (counts and
//   timings, amounts hidden).
// - Historical (legacy) requests live in their own tables and are never mixed in (§20.1).
// - Approval time: closed APPROVED cycles, started → closed. Overdue: PENDING steps past
//   CFG-04 business days (F5 calendar). Multi-step indicator: approved cycles where one person
//   decided two or more steps (D-21 transparency, ND-38).
// - The executive dashboard is the same aggregate over every project; it holds no personal data.
// - Approver performance (Finance Manager, Senior Management): decisions per approver.
import type {
  ApproverPerformanceResponse,
  ReportQuery,
  ReportSummaryResponse,
} from '@naqsh/contracts';
import { addBusinessDays } from '@naqsh/policy';
import type { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type Db,
  getSettings,
  type Logger,
  resolveProjectScope,
} from '../../core/index.js';

const HOUR_MS = 3_600_000;

export type Summary = z.input<typeof ReportSummaryResponse>;
type Query = Pick<z.output<typeof ReportQuery>, 'from' | 'to' | 'projectId'>;

interface Scope {
  readonly where: object;
  readonly amountsHidden: boolean;
}

/** Report scope of the reader; `all` ignores roles (executive dashboard, period summary). */
export const reportScope = async (db: Db, actor: AuthSession | 'all'): Promise<Scope> => {
  if (actor === 'all') return { where: {}, amountsHidden: false };
  const scope = await resolveProjectScope(db, actor, 'reports.read');
  if (!scope.granted) throw new AppError('FORBIDDEN');
  if (scope.allProjects) return { where: {}, amountsHidden: scope.operationalOnly };
  return { where: { projectId: { in: [...scope.projectIds] } }, amountsHidden: false };
};

const baseWhere = (scope: Scope, query: Query) => ({
  AND: [
    scope.where,
    { status: { not: 'DRAFT' as const } },
    query.projectId ? { projectId: query.projectId } : {},
    query.from || query.to
      ? {
          createdAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lte: new Date(query.to) } : {}),
          },
        }
      : {},
  ],
});

const money = (value: { toFixed(d: number): string } | null | undefined, hidden: boolean) =>
  hidden || !value ? '0.00' : value.toFixed(2);

const round = (value: number) => Math.round(value * 100) / 100;

export const buildSummary = async (
  deps: { db: Db; logger: Logger },
  scope: Scope,
  query: Query,
  now: Date,
): Promise<Summary> => {
  const { db } = deps;
  const where = baseWhere(scope, query);
  const hidden = scope.amountsHidden;

  const [byStatus, byProject, budgetExceededCount, quoteExceptionCount] = await Promise.all([
    db.purchaseRequest.groupBy({
      by: ['status'],
      where,
      _count: { _all: true },
      _sum: { totalAmount: true },
      orderBy: { status: 'asc' },
    }),
    db.purchaseRequest.groupBy({
      by: ['projectId'],
      where,
      _count: { _all: true },
      _sum: { totalAmount: true },
      orderBy: { projectId: 'asc' },
    }),
    db.purchaseRequest.count({ where: { AND: [where, { budgetExceeded: true }] } }),
    db.purchaseRequest.count({ where: { AND: [where, { quoteException: { not: 'NONE' } }] } }),
  ]);

  const approvedCycles = await db.approvalCycle.findMany({
    where: { status: 'APPROVED', closedAt: { not: null }, request: where },
    select: {
      startedAt: true,
      closedAt: true,
      steps: { where: { decision: 'APPROVED' }, select: { decidedById: true } },
    },
  });
  const hours = approvedCycles.flatMap((c) =>
    c.closedAt ? [(c.closedAt.getTime() - c.startedAt.getTime()) / HOUR_MS] : [],
  );
  const multiStepSamePersonCount = approvedCycles.filter((c) => {
    const deciders = c.steps.flatMap((s) => (s.decidedById ? [s.decidedById] : []));
    return new Set(deciders).size < deciders.length;
  }).length;

  const settings = await getSettings(
    db,
    ['CFG-04.overdue_business_days', 'CFG-04.work_days', 'CFG-04.holidays'],
    deps.logger,
  );
  const calendar = {
    workDays: settings['CFG-04.work_days'],
    holidays: settings['CFG-04.holidays'],
  };
  const pending = await db.approvalStep.findMany({
    where: {
      status: 'PENDING',
      assignedAt: { not: null },
      cycle: { status: 'ACTIVE', request: where },
    },
    select: { assignedAt: true },
  });
  const overdueSteps = pending.filter(
    (s) =>
      s.assignedAt &&
      addBusinessDays(s.assignedAt.getTime(), settings['CFG-04.overdue_business_days'], calendar) <=
        now.getTime(),
  ).length;

  return {
    byStatus: byStatus.map((row) => ({
      status: row.status,
      count: row._count._all,
      totalAmount: money(row._sum.totalAmount, hidden),
    })),
    byProject: byProject.map((row) => ({
      projectId: row.projectId,
      count: row._count._all,
      totalAmount: money(row._sum.totalAmount, hidden),
    })),
    averageApprovalHours:
      hours.length === 0 ? null : round(hours.reduce((a, b) => a + b, 0) / hours.length),
    overdueSteps,
    budgetExceededCount,
    quoteExceptionCount,
    multiStepSamePersonCount,
    amountsHidden: hidden,
  };
};

/** Figures for a reporting period over every project (WF-02 period reports, N2). */
export const periodSummary = (
  deps: { db: Db; logger: Logger },
  period: { from: Date; to: Date },
  now: Date,
) =>
  buildSummary(
    deps,
    { where: {}, amountsHidden: false },
    { from: period.from.toISOString(), to: period.to.toISOString() },
    now,
  );

export const approverPerformance = async (
  db: Db,
  query: Query,
): Promise<z.input<typeof ApproverPerformanceResponse>> => {
  const steps = await db.approvalStep.findMany({
    where: {
      decidedById: { not: null },
      decidedAt: { not: null },
      decision: { not: null },
      cycle: { request: baseWhere({ where: {}, amountsHidden: false }, query) },
    },
    select: {
      decidedById: true,
      decision: true,
      assignedAt: true,
      decidedAt: true,
      decidedBy: { select: { fullName: true } },
    },
  });
  const rows = new Map<
    string,
    { fullName: string; approvals: number; rejections: number; hours: number[] }
  >();
  for (const step of steps) {
    if (!step.decidedById || !step.decidedBy) continue;
    const row = rows.get(step.decidedById) ?? {
      fullName: step.decidedBy.fullName,
      approvals: 0,
      rejections: 0,
      hours: [],
    };
    if (step.decision === 'APPROVED') row.approvals += 1;
    else row.rejections += 1;
    if (step.assignedAt && step.decidedAt) {
      row.hours.push((step.decidedAt.getTime() - step.assignedAt.getTime()) / HOUR_MS);
    }
    rows.set(step.decidedById, row);
  }
  return {
    items: [...rows.entries()]
      .map(([userId, r]) => ({
        userId,
        fullName: r.fullName,
        decisions: r.approvals + r.rejections,
        approvals: r.approvals,
        rejections: r.rejections,
        averageDecisionHours:
          r.hours.length === 0 ? null : round(r.hours.reduce((a, b) => a + b, 0) / r.hours.length),
      }))
      .sort((a, b) => b.decisions - a.decisions || a.userId.localeCompare(b.userId)),
  };
};

// ------------------------------------------------------------------------------------------------
// CSV (§8.2 "CSV where allowed": the same readers, the same scope)
// ------------------------------------------------------------------------------------------------

const cell = (value: string | number | null) => {
  const text = value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const summaryCsv = (summary: Summary): string => {
  const rows: (string | number | null)[][] = [['section', 'key', 'count', 'total_amount']];
  for (const r of summary.byStatus) rows.push(['status', r.status, r.count, r.totalAmount]);
  for (const r of summary.byProject) rows.push(['project', r.projectId, r.count, r.totalAmount]);
  rows.push(['metric', 'average_approval_hours', summary.averageApprovalHours ?? null, null]);
  rows.push(['metric', 'overdue_steps', summary.overdueSteps, null]);
  rows.push(['metric', 'budget_exceeded', summary.budgetExceededCount, null]);
  rows.push(['metric', 'quote_exceptions', summary.quoteExceptionCount, null]);
  rows.push(['metric', 'multi_step_same_person', summary.multiStepSamePersonCount, null]);
  return `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
};

export const performanceCsv = (report: z.input<typeof ApproverPerformanceResponse>): string => {
  const rows: (string | number | null)[][] = [
    ['user_id', 'full_name', 'decisions', 'approvals', 'rejections', 'average_decision_hours'],
    ...report.items.map((r) => [
      r.userId,
      r.fullName,
      r.decisions,
      r.approvals,
      r.rejections,
      r.averageDecisionHours ?? null,
    ]),
  ];
  return `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
};
