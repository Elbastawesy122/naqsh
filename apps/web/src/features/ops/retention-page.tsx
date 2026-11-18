'use client';

// Records due for disposal (OD-6, approved 2026-11-18; §20.3). The Auditor reviews and places or
// lifts a legal hold; Senior Management approves or rejects disposal of a reviewed record that is
// not on hold. Every action is audited and needs step-up MFA. Disposal itself is NOT executed: it
// stays disabled until the legal opinion (EX-11); an approval is a recorded decision.
import {
  type DisposalDecision,
  RetentionReviewDto,
  RetentionReviewListResponse,
} from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';

import { ReasonDialog, useDialogTarget } from '@/components/shared/reason-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';
import { createQueryKeys } from '@/lib/query/keys';
import { usePermissions } from '@/lib/query/use-permissions';

const retentionKeys = createQueryKeys('ops');
type Review = z.output<typeof RetentionReviewDto>;
type Action =
  | { kind: 'hold' | 'unhold'; id: string }
  | { kind: 'decide'; id: string; decision: z.infer<typeof DisposalDecision> };

export function RetentionPage() {
  const { can } = usePermissions();
  const queryClient = useQueryClient();
  const dialog = useDialogTarget<Action>();
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: retentionKeys.list({ kind: 'retention' }),
    queryFn: ({ signal }) =>
      apiRequest('/api/retention-reviews', { schema: RetentionReviewListResponse, signal }),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: retentionKeys.all });
  const auditor = can('retention.review');
  const decider = can('retention.decide_disposal');

  const review = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/api/retention-reviews/${id}/review`, {
        method: 'POST',
        body: {},
        schema: RetentionReviewDto,
      });
      await refresh();
    } catch (caught) {
      setError(formErrorsFrom(caught).form);
    }
  };

  const columns: DataTableColumn<Review>[] = [
    {
      id: 'record',
      header: 'السجل',
      cell: (r) =>
        r.reference ? (
          <Link href={`/requests/${r.reference}`} className="text-primary hover:underline">
            <bdi dir="ltr">{r.reference}</bdi>
          </Link>
        ) : (
          <bdi dir="ltr" className="text-xs">
            {r.entityType} {r.entityId.slice(0, 8)}
          </bdi>
        ),
    },
    { id: 'eligible', header: 'مستحق منذ', cell: (r) => <DateTime value={r.eligibleAt} /> },
    {
      id: 'state',
      header: 'الحالة',
      className: 'whitespace-normal',
      cell: (r) => (
        <span className="flex flex-wrap gap-1">
          <Badge variant={r.status === 'REVIEWED' ? 'success' : 'warning'}>
            {r.status === 'REVIEWED' ? 'رُوجع' : 'بانتظار المراجعة'}
          </Badge>
          {r.legalHold ? <Badge variant="danger">مانع قانوني</Badge> : null}
          {r.disposalDecision === 'APPROVED' ? (
            <Badge variant="info">اعتُمد الإتلاف (لم يُنفذ)</Badge>
          ) : null}
          {r.disposalDecision === 'REJECTED' ? <Badge variant="neutral">رُفض الإتلاف</Badge> : null}
        </span>
      ),
    },
    {
      id: 'reason',
      header: 'السبب',
      className: 'max-w-64 whitespace-normal text-xs',
      cell: (r) => r.legalHoldReason ?? r.disposalDecisionReason ?? '—',
    },
    {
      id: 'actions',
      header: <span className="sr-only">إجراءات</span>,
      align: 'end',
      cell: (r) => (
        <span className="flex flex-wrap justify-end gap-1">
          {auditor && r.status === 'PENDING' ? (
            <Button size="sm" variant="outline" onClick={() => void review(r.id)}>
              مراجعة
            </Button>
          ) : null}
          {auditor ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                dialog.open({ kind: r.legalHold ? 'unhold' : 'hold', id: r.id });
              }}
            >
              {r.legalHold ? 'رفع المانع' : 'وضع مانع قانوني'}
            </Button>
          ) : null}
          {decider && r.status === 'REVIEWED' && !r.legalHold && r.disposalDecision === null ? (
            <>
              <Button
                size="sm"
                onClick={() => {
                  dialog.open({ kind: 'decide', id: r.id, decision: 'APPROVED' });
                }}
              >
                اعتماد الإتلاف
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  dialog.open({ kind: 'decide', id: r.id, decision: 'REJECTED' });
                }}
              >
                رفض الإتلاف
              </Button>
            </>
          ) : null}
        </span>
      ),
    },
  ];

  const target = dialog.target;
  return (
    <div className="grid gap-4">
      <h1 className="text-2xl font-bold">السجلات المستحقة للإتلاف</h1>
      <Alert>
        <AlertDescription>
          يراجع المدقق السجلات ويضع المانع القانوني عند وجود نزاع أو تدقيق أو التزام، وتعتمد الإدارة
          العليا الإتلاف أو ترفضه. السجل تحت مانع قانوني لا يُعتمد إتلافه.{' '}
          <strong>التنفيذ الفعلي للإتلاف معطل</strong> حتى صدور الرأي القانوني (EX-11).
        </AlertDescription>
      </Alert>
      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <DataTable
        caption="السجلات المستحقة للإتلاف"
        columns={columns}
        rows={list.data?.items}
        getRowId={(r) => r.id}
        isLoading={list.isPending}
        error={list.error}
        emptyMessage="لا توجد سجلات مستحقة للمراجعة حاليًا (المدة الافتراضية 3 سنوات بعد الإغلاق)."
      />
      <ReasonDialog
        {...dialog.props}
        title={
          target?.kind === 'hold'
            ? 'وضع مانع قانوني'
            : target?.kind === 'unhold'
              ? 'رفع المانع القانوني'
              : target?.kind === 'decide' && target.decision === 'APPROVED'
                ? 'اعتماد الإتلاف'
                : 'رفض الإتلاف'
        }
        description={
          target?.kind === 'decide' && target.decision === 'APPROVED'
            ? 'قرار مسجل فقط: التنفيذ معطل حتى الرأي القانوني (EX-11).'
            : target?.kind === 'hold'
              ? 'يمنع المانع اعتماد الإتلاف، ويسحب أي اعتماد سابق.'
              : undefined
        }
        confirmLabel="تأكيد"
        onConfirm={async (reason) => {
          if (!target) return;
          if (target.kind === 'decide') {
            await apiRequest(`/api/retention-reviews/${target.id}/disposal-decision`, {
              method: 'POST',
              body: { decision: target.decision, reason },
            });
          } else {
            await apiRequest(`/api/retention-reviews/${target.id}/legal-hold`, {
              method: 'POST',
              body: { legalHold: target.kind === 'hold', reason },
            });
          }
          await refresh();
        }}
      />
    </div>
  );
}
