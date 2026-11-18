'use client';

// Request details (B1): header, items and flags, with slots that later phases fill in I1
// (§23.2 rule 5): attachments panel (B2) and approval timeline and actions (C1).
// Requester actions here: edit (DRAFT/REJECTED), cancel (DRAFT/REJECTED, with a reason) and
// "new request from this one" (APPROVED/CANCELLED/REJECTED, supersedes link, D-04).
import { PurchaseRequestDto } from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

import { ReasonDialog, useDialogTarget } from '@/components/shared/reason-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DateTime } from '@/components/ui/date-time';
import { ExceptionBadge, PriorityBadge, RequestStatusBadge } from '@/components/ui/status-badges';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  ApprovalTimeline,
  approvalKeys,
  DecisionPanel,
  RequestWorkflowActions,
} from '@/features/approvals/approval-panel';
import { AiSuggestionsPanel } from '@/features/ai-support/ai-panels';
import { AttachmentsPanel } from '@/features/attachments/attachments-panel';
import { apiRequest } from '@/lib/api';
import { usePermissions } from '@/lib/query/use-permissions';

import { RequestForm } from './request-form';
import { requestKeys } from './request-shared';

const useRequest = (requestNo: string) =>
  useQuery({
    queryKey: requestKeys.detail(requestNo),
    queryFn: ({ signal }) =>
      apiRequest(`/api/requests/${requestNo}`, { schema: PurchaseRequestDto, signal }),
  });

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

type Action = 'cancel' | 'supersede';

export function RequestDetail({ requestNo }: { requestNo: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { userId, roles } = usePermissions();
  const request = useRequest(requestNo);
  const dialog = useDialogTarget<Action>();

  if (request.isPending) return <p className="text-muted-foreground">جارٍ التحميل…</p>;
  if (request.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>تعذّر عرض الطلب، أو أنه غير متاح لك.</AlertDescription>
      </Alert>
    );
  }
  const r = request.data;
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: requestKeys.all });
    await queryClient.invalidateQueries({ queryKey: approvalKeys.all });
  };
  const mine = r.requesterId === userId;
  const editable = mine && (r.status === 'DRAFT' || r.status === 'REJECTED');
  const supersedable =
    mine && (r.status === 'APPROVED' || r.status === 'CANCELLED' || r.status === 'REJECTED');

  const run = async (action: Action, reason: string | undefined) => {
    if (action === 'cancel') {
      await apiRequest(`/api/requests/${r.requestNo}/cancel`, {
        method: 'POST',
        body: { version: r.version, reason },
      });
      await queryClient.invalidateQueries({ queryKey: requestKeys.all });
      return;
    }
    const created = await apiRequest(`/api/requests/${r.requestNo}/supersede`, {
      method: 'POST',
      body: { reason },
      schema: PurchaseRequestDto,
    });
    await queryClient.invalidateQueries({ queryKey: requestKeys.all });
    router.push(`/requests/${created.requestNo}/edit`);
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-bold">
            <bdi dir="ltr">{r.requestNo}</bdi> — {r.title}
          </h1>
          <div className="flex flex-wrap gap-2">
            <RequestStatusBadge status={r.status} />
            <PriorityBadge priority={r.priority} />
            {r.budgetExceeded === true ? <ExceptionBadge kind="budget_overrun" /> : null}
            {r.quoteException !== 'NONE' ? (
              <ExceptionBadge kind="quote_exception" value={r.quoteException} />
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {editable ? (
            <Button asChild variant="outline" data-testid="request-edit">
              <Link href={`/requests/${r.requestNo}/edit`}>تعديل</Link>
            </Button>
          ) : null}
          {editable ? (
            <Button
              variant="outline"
              onClick={() => {
                dialog.open('cancel');
              }}
            >
              إلغاء الطلب
            </Button>
          ) : null}
          {supersedable ? (
            <Button
              onClick={() => {
                dialog.open('supersede');
              }}
            >
              إنشاء طلب جديد من هذا
            </Button>
          ) : null}
        </div>
      </div>

      <RequestWorkflowActions request={r} onChanged={refresh} />
      <DecisionPanel request={r} onChanged={refresh} />

      {r.supersedesRequestNo !== null ? (
        <Alert>
          <AlertDescription>
            هذا الطلب بديل للطلب{' '}
            <Link href={`/requests/${r.supersedesRequestNo}`} className="text-primary underline">
              <bdi dir="ltr">{r.supersedesRequestNo}</bdi>
            </Link>
            .
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>البيانات</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 sm:grid-cols-3">
            <Field label="المورد (لقطة الحفظ)">{r.supplier.name}</Field>
            <Field label="الإجمالي">
              <Amount value={r.totalAmount} className="font-semibold" />
            </Field>
            <Field label="تاريخ الإنشاء">
              <DateTime value={r.createdAt} />
            </Field>
            {r.purpose ? <Field label="الغرض">{r.purpose}</Field> : null}
            {r.urgencyReason ? <Field label="سبب الاستعجال">{r.urgencyReason}</Field> : null}
            <Field label="تجاوز الميزانية">
              {r.budgetExceeded === null ? 'لم يُحدد' : r.budgetExceeded ? 'نعم' : 'لا'}
              {r.budgetReason ? ` — ${r.budgetReason}` : ''}
            </Field>
            {r.quoteExceptionReason ? (
              <Field label="مبرر استثناء العروض">{r.quoteExceptionReason}</Field>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>الأصناف</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>الوصف</TableHead>
                <TableHead>الكمية</TableHead>
                <TableHead>الوحدة</TableHead>
                <TableHead>سعر الوحدة</TableHead>
                <TableHead>الإجمالي</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.items.map((item) => (
                <TableRow key={item.lineNo}>
                  <TableCell>{item.lineNo}</TableCell>
                  <TableCell>{item.description}</TableCell>
                  <TableCell>
                    <bdi dir="ltr">{item.quantity}</bdi>
                  </TableCell>
                  <TableCell>{item.unit}</TableCell>
                  <TableCell>
                    <Amount value={item.unitPrice} />
                  </TableCell>
                  <TableCell>
                    <Amount value={item.lineTotal} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Attachments (B2), assembled ahead of I1 because it does not depend on C1. Shown to the
          viewers the API allows (§8.3): the requester always; after submission the other
          request readers except Admin (the API still answers 404 to anyone it refuses). */}
      {mine ||
      (r.status !== 'DRAFT' && roles.some((role) => role !== 'ADMIN' && role !== 'REQUESTER')) ? (
        <div data-slot="request-attachments">
          <AttachmentsPanel requestNo={r.requestNo} editable={editable} />
        </div>
      ) : null}
      <AiSuggestionsPanel requestNo={r.requestNo} />
      <div data-slot="request-approvals">
        <ApprovalTimeline requestNo={r.requestNo} />
      </div>

      <ReasonDialog
        {...dialog.props}
        title={dialog.target === 'cancel' ? 'إلغاء الطلب' : 'إنشاء طلب جديد من هذا'}
        description={
          dialog.target === 'cancel'
            ? 'الإلغاء نهائي ولا يُعاد فتح الطلب.'
            : 'يُنشأ طلب جديد كمسودة برقم جديد ويرتبط بهذا الطلب.'
        }
        confirmLabel={dialog.target === 'cancel' ? 'إلغاء الطلب' : 'إنشاء'}
        destructive={dialog.target === 'cancel'}
        onConfirm={async (reason) => {
          if (dialog.target !== null) await run(dialog.target, reason);
        }}
      />
    </div>
  );
}

export function RequestEdit({ requestNo }: { requestNo: string }) {
  const request = useRequest(requestNo);
  if (request.isPending) return <p className="text-muted-foreground">جارٍ التحميل…</p>;
  if (request.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>تعذّر عرض الطلب، أو أنه غير متاح لك.</AlertDescription>
      </Alert>
    );
  }
  return <RequestForm key={request.data.version} request={request.data} />;
}
