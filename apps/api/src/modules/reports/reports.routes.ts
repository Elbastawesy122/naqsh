// E2 endpoints: summary (reports.read, scoped), approver performance (Finance Manager and Senior
// Management), executive dashboard (aggregate, no personal data). `format=csv` returns a CSV file.
import { ApproverPerformanceResponse, ReportQuery, ReportSummaryResponse } from '@naqsh/contracts';
import type { Response } from 'express';

import {
  AppError,
  type AuthSession,
  type CoreDeps,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import {
  approverPerformance,
  buildSummary,
  performanceCsv,
  reportScope,
  summaryCsv,
} from './reports.service.js';

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};

const sendCsv = (res: Response, name: string, csv: string) => {
  res
    .status(200)
    .set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}.csv"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    .send(csv);
};

export const createReportRoutes = (
  core: Pick<CoreDeps, 'db' | 'logger'>,
): readonly RouteImplementation[] => {
  const deps = { db: core.db, logger: core.logger };
  return [
    {
      method: 'GET',
      path: '/api/reports/summary',
      handler: async (args) => {
        const query = parseOrThrow(ReportQuery, args.req.query);
        const scope = await reportScope(deps.db, actorOf(args));
        const summary = ReportSummaryResponse.parse(
          await buildSummary(deps, scope, query, args.now),
        );
        if (query.format === 'csv') sendCsv(args.res, 'report-summary', summaryCsv(summary));
        else args.res.json(summary);
      },
    },
    {
      method: 'GET',
      path: '/api/reports/approver-performance',
      handler: async (args) => {
        const query = parseOrThrow(ReportQuery, args.req.query);
        const report = ApproverPerformanceResponse.parse(await approverPerformance(deps.db, query));
        if (query.format === 'csv')
          sendCsv(args.res, 'approver-performance', performanceCsv(report));
        else args.res.json(report);
      },
    },
    {
      method: 'GET',
      path: '/api/reports/executive-dashboard',
      handler: async (args) => {
        const query = parseOrThrow(ReportQuery, args.req.query);
        if (query.format === 'csv') {
          throw new AppError('VALIDATION_FAILED', 'The dashboard has no CSV export.', [
            { path: 'format', message: 'اللوحة لا تُصدَّر؛ استخدم التقارير.' },
          ]);
        }
        const summary = await buildSummary(
          deps,
          await reportScope(deps.db, 'all'),
          query,
          args.now,
        );
        args.res.json(ReportSummaryResponse.parse(summary));
      },
    },
  ];
};
