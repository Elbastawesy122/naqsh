'use client';

// Reports and executive dashboard (E2). The summary follows the reader's scope (PM: its projects;
// Admin: counts without amounts). Approver performance shows for Finance and Senior Management;
// the executive dashboard (aggregate, no personal data) for executives. CSV through the API.
import { ApproverPerformanceResponse, ReportSummaryResponse } from '@naqsh/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { apiRequest } from '@/lib/api';
import { REQUEST_STATUS_LABELS } from '@/lib/i18n/labels';
import { createQueryKeys } from '@/lib/query/keys';
import { usePermissions } from '@/lib/query/use-permissions';
import { AiInsightPanel } from '@/features/ai-support/ai-panels';

/** Label of the previous Riyadh calendar month, as the report periods use it. */
const previousMonth = () => {
  const local = new Date(Date.now() + 3 * 3_600_000);
  const prev = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1));
  return `monthly-${String(prev.getUTCFullYear())}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
};

const reportKeys = createQueryKeys('reports');
type Summary = z.output<typeof ReportSummaryResponse>;

const toIso = (date: string, end: boolean) =>
  date ? new Date(`${date}T${end ? '23:59:59' : '00:00:00'}+03:00`).toISOString() : undefined;

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function SummaryView({ summary }: { summary: Summary }) {
  const hidden = summary.amountsHidden;
  return (
    <div className="grid gap-4">
      {hidden ? (
        <Alert>
          <AlertDescription>عرض تشغيلي: الأعداد والأزمنة فقط، دون المبالغ.</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
        <Metric label="متوسط زمن الاعتماد (ساعة)" value={summary.averageApprovalHours ?? '—'} />
        <Metric label="مراحل متأخرة" value={summary.overdueSteps} />
        <Metric label="تجاوز الميزانية" value={summary.budgetExceededCount} />
        <Metric label="استثناء العروض" value={summary.quoteExceptionCount} />
        <Metric label="اعتماد متعدد المراحل لنفس الشخص" value={summary.multiStepSamePersonCount} />
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>الحالة</TableHead>
            <TableHead>العدد</TableHead>
            {hidden ? null : <TableHead>الإجمالي</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {summary.byStatus.map((row) => (
            <TableRow key={row.status}>
              <TableCell>{REQUEST_STATUS_LABELS[row.status]}</TableCell>
              <TableCell className="tabular-nums">{row.count}</TableCell>
              {hidden ? null : (
                <TableCell>
                  <Amount value={row.totalAmount} />
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-xs text-muted-foreground">
        الطلبات المرسلة فقط (لا تشمل المسودات ولا البيانات التاريخية). عدد المشاريع:{' '}
        {summary.byProject.length}.
      </p>
    </div>
  );
}

export function ReportsPage() {
  const { can } = usePermissions();
  const [draft, setDraft] = useState({ from: '', to: '' });
  const [range, setRange] = useState(draft);
  const query = Object.fromEntries(
    Object.entries({ from: toIso(range.from, false), to: toIso(range.to, true) }).filter(
      ([, v]) => v !== undefined,
    ),
  ) as Record<string, string>;

  const summary = useQuery({
    queryKey: reportKeys.list({ kind: 'summary', ...query }),
    queryFn: ({ signal }) =>
      apiRequest('/api/reports/summary', { query, schema: ReportSummaryResponse, signal }),
    enabled: can('reports.read'),
  });
  const performance = useQuery({
    queryKey: reportKeys.list({ kind: 'performance', ...query }),
    queryFn: ({ signal }) =>
      apiRequest('/api/reports/approver-performance', {
        query,
        schema: ApproverPerformanceResponse,
        signal,
      }),
    enabled: can('reports.approver_performance'),
  });
  const dashboard = useQuery({
    queryKey: reportKeys.list({ kind: 'dashboard', ...query }),
    queryFn: ({ signal }) =>
      apiRequest('/api/reports/executive-dashboard', {
        query,
        schema: ReportSummaryResponse,
        signal,
      }),
    enabled: can('reports.executive_dashboard') && !can('reports.read'),
  });
  const csvHref = (path: string) =>
    `${path}?${new URLSearchParams({ ...query, format: 'csv' }).toString()}`;

  return (
    <div className="grid gap-4">
      <AiInsightPanel period={previousMonth()} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-bold">التقارير</h1>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setRange(draft);
          }}
        >
          {(['from', 'to'] as const).map((key) => (
            <div key={key} className="grid gap-1">
              <Label htmlFor={`report-${key}`}>{key === 'from' ? 'من تاريخ' : 'إلى تاريخ'}</Label>
              <Input
                id={`report-${key}`}
                type="date"
                dir="ltr"
                value={draft[key]}
                onChange={(e) => {
                  setDraft({ ...draft, [key]: e.target.value });
                }}
              />
            </div>
          ))}
          <Button type="submit" variant="outline">
            تطبيق
          </Button>
        </form>
      </div>

      {can('reports.read') ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>ملخص الطلبات</CardTitle>
            <Button asChild size="sm" variant="outline">
              <a href={csvHref('/api/reports/summary')} download>
                تصدير CSV
              </a>
            </Button>
          </CardHeader>
          <CardContent>
            {summary.data ? <SummaryView summary={summary.data} /> : null}
            {summary.isError ? (
              <p className="text-sm text-destructive">تعذّر تحميل التقرير.</p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {dashboard.data ? (
        <Card>
          <CardHeader>
            <CardTitle>لوحة الإدارة العليا</CardTitle>
          </CardHeader>
          <CardContent>
            <SummaryView summary={dashboard.data} />
          </CardContent>
        </Card>
      ) : null}

      {can('reports.approver_performance') ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>أداء المعتمدين</CardTitle>
            <Button asChild size="sm" variant="outline">
              <a href={csvHref('/api/reports/approver-performance')} download>
                تصدير CSV
              </a>
            </Button>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>المعتمد</TableHead>
                  <TableHead>القرارات</TableHead>
                  <TableHead>اعتماد</TableHead>
                  <TableHead>رفض</TableHead>
                  <TableHead>متوسط زمن القرار (ساعة)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(performance.data?.items ?? []).map((row) => (
                  <TableRow key={row.userId}>
                    <TableCell>{row.fullName}</TableCell>
                    <TableCell className="tabular-nums">{row.decisions}</TableCell>
                    <TableCell className="tabular-nums">{row.approvals}</TableCell>
                    <TableCell className="tabular-nums">{row.rejections}</TableCell>
                    <TableCell className="tabular-nums">
                      {row.averageDecisionHours ?? '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
