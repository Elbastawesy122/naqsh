'use client';

// Approval workflow UI (C1, OD-1). The API decides everything (authority, versions, rules); these
// components only show the state and send the user's choice. Decisions need step-up MFA: the shared
// re-authentication dialog handles REAUTH_REQUIRED and retries.
//
// - RequestWorkflowActions: submit / withdraw / cancel while pending (requester), cancel after
//   approval (Finance or Senior Management).
// - DecisionPanel: shown when the caller's inbox holds this request's pending step. The PM step can
//   also confirm or correct the budget-overrun answer (OD-1: a correction to "yes" adds the Finance
//   and CEO steps; a correction to "no" is recorded and never removes a step).
// - ApprovalTimeline: every cycle with its steps and decisions (§7.1).
import {
  ApprovalCycleDto,
  type Authority,
  InboxResponse,
  type Priority,
  type PurchaseRequestDto,
  RequestTimelineResponse,
} from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';

import { ReasonDialog, useDialogTarget } from '@/components/shared/reason-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Amount } from '@/components/ui/amount';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
import { Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PriorityBadge } from '@/components/ui/status-badges';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';
import { createQueryKeys } from '@/lib/query/keys';
import { usePermissions } from '@/lib/query/use-permissions';

export const approvalKeys = createQueryKeys('approvals');
type Request = z.output<typeof PurchaseRequestDto>;
type InboxItem = z.output<typeof InboxResponse>['items'][number];

export const AUTHORITY_LABELS: Record<Authority, string> = {
  PM: 'مدير المشروع',
  FINANCE: 'المدير المالي',
  CEO: 'الرئيس التنفيذي',
  DEPUTY_CEO: 'نائب الرئيس التنفيذي',
};
const STEP_STATUS: Record<
  string,
  { label: string; variant: 'neutral' | 'info' | 'success' | 'danger' | 'warning' }
> = {
  WAITING: { label: 'بانتظار دوره', variant: 'neutral' },
  PENDING: { label: 'بانتظار القرار', variant: 'info' },
  APPROVED: { label: 'معتمد', variant: 'success' },
  REJECTED: { label: 'مرفوض', variant: 'danger' },
  CLOSED: { label: 'أُغلق', variant: 'neutral' },
};
const CYCLE_STATUS: Record<string, string> = {
  ACTIVE: 'جارية',
  APPROVED: 'معتمدة',
  REJECTED: 'مرفوضة',
  WITHDRAWN: 'مسحوبة للتعديل',
  CANCELLED: 'ملغاة',
};
const BLOCKED: Record<string, string> = {
  SUPPLIER_SUSPENDED: 'المورد موقوف: الاعتماد معطل، والرفض متاح.',
  NO_ELIGIBLE_APPROVER: 'لا يوجد معتمد مؤهل لهذه المرحلة: أُبلغت الإدارة العليا لتعيين بديل.',
};

const useInbox = () =>
  useQuery({
    queryKey: approvalKeys.list({ kind: 'inbox' }),
    queryFn: ({ signal }) => apiRequest('/api/approvals/inbox', { schema: InboxResponse, signal }),
  });

const shortId = (id: string | null) => (id ? id.slice(0, 8) : '—');

// ------------------------------------------------------------------------------------------------

type Action = 'withdraw' | 'cancel-pending' | 'cancel-approved';

export function RequestWorkflowActions({
  request,
  onChanged,
}: {
  request: Request;
  onChanged: () => Promise<void>;
}) {
  const { userId, can } = usePermissions();
  const dialog = useDialogTarget<Action>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mine = request.requesterId === userId;

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      await apiRequest(`/api/requests/${request.requestNo}/submit`, {
        method: 'POST',
        body: { version: request.version },
      });
      await onChanged();
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(
        issues.fields.length ? issues.fields.map((f) => f.message).join(' • ') : issues.form,
      );
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: Action, reason: string | undefined) => {
    await apiRequest(`/api/requests/${request.requestNo}/${action}`, {
      method: 'POST',
      body:
        action === 'withdraw' ? { version: request.version } : { version: request.version, reason },
    });
    await onChanged();
  };

  const canSubmit = mine && (request.status === 'DRAFT' || request.status === 'REJECTED');
  const pending = mine && request.status === 'PENDING_APPROVAL';
  const cancelApproved = request.status === 'APPROVED' && can('requests.cancel_approved');
  if (!canSubmit && !pending && !cancelApproved) return null;

  return (
    <div className="grid gap-2" data-testid="workflow-actions">
      <div className="flex flex-wrap gap-2">
        {canSubmit ? (
          <Button disabled={busy} onClick={() => void submit()} data-testid="request-submit">
            {request.status === 'REJECTED' ? 'إعادة التقديم للاعتماد' : 'إرسال للاعتماد'}
          </Button>
        ) : null}
        {pending ? (
          <>
            <Button
              variant="outline"
              onClick={() => {
                dialog.open('withdraw');
              }}
            >
              سحب للتعديل
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                dialog.open('cancel-pending');
              }}
            >
              إلغاء الطلب
            </Button>
          </>
        ) : null}
        {cancelApproved ? (
          <Button
            variant="outline"
            onClick={() => {
              dialog.open('cancel-approved');
            }}
          >
            إلغاء بعد الاعتماد
          </Button>
        ) : null}
      </div>
      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription data-testid="submit-error">{error}</AlertDescription>
        </Alert>
      ) : null}
      <ReasonDialog
        {...dialog.props}
        title={
          dialog.target === 'withdraw'
            ? 'سحب الطلب للتعديل'
            : dialog.target === 'cancel-pending'
              ? 'إلغاء الطلب أثناء الاعتماد'
              : 'إلغاء الطلب بعد اعتماده'
        }
        description={
          dialog.target === 'withdraw'
            ? 'تُغلق الدورة الحالية بقراراتها، ويعود الطلب مسودة بنفس الرقم. يُبلَّغ المعتمد الحالي.'
            : 'الإلغاء نهائي ولا يُعاد فتح الطلب. سجل الاعتماد يبقى كاملًا.'
        }
        optional={dialog.target === 'withdraw'}
        destructive={dialog.target !== 'withdraw'}
        confirmLabel={dialog.target === 'withdraw' ? 'سحب' : 'تأكيد الإلغاء'}
        onConfirm={async (reason) => {
          if (dialog.target) await run(dialog.target, reason);
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------

const KEEP = 'KEEP';

export function DecisionPanel({
  request,
  onChanged,
}: {
  request: Request;
  onChanged: () => Promise<void>;
}) {
  const inbox = useInbox();
  const item = inbox.data?.items.find((i) => i.requestNo === request.requestNo);
  const [comment, setComment] = useState('');
  const [ack, setAck] = useState(false);
  const [priority, setPriority] = useState<Priority | typeof KEEP>(KEEP);
  const [correction, setCorrection] = useState<'YES' | 'NO' | typeof KEEP>(KEEP);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!item || request.status !== 'PENDING_APPROVAL') return null;
  const isPm = item.requiredAuthority === 'PM';
  // The server decides whether an acknowledgement is required (§5.3 item 4); the box is offered
  // whenever the request carries an overrun answer, and the server's message explains a refusal.
  const showAck =
    !isPm && (request.budgetExceeded === true || item.badges.includes('BUDGET_EXCEEDED'));

  const send = async (decision: 'APPROVED' | 'REJECTED') => {
    setError(null);
    if (decision === 'REJECTED' && comment.trim() === '') {
      setError('سبب الرفض إلزامي.');
      return;
    }
    setBusy(true);
    try {
      await apiRequest(`/api/approvals/steps/${item.stepId}/decision`, {
        method: 'POST',
        schema: ApprovalCycleDto,
        body: {
          version: request.version,
          decision,
          ...(comment.trim() ? { comment: comment.trim() } : {}),
          ...(showAck && decision === 'APPROVED' ? { budgetExceptionAck: ack } : {}),
          ...(isPm && priority !== KEEP ? { priorityDecision: priority } : {}),
          ...(isPm && decision === 'APPROVED' && correction !== KEEP
            ? { budgetExceededCorrection: correction === 'YES' }
            : {}),
        },
      });
      setComment('');
      await onChanged();
      await inbox.refetch();
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(
        issues.fields.length ? issues.fields.map((f) => f.message).join(' • ') : issues.form,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="decision-panel">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          قرارك في مرحلة: {AUTHORITY_LABELS[item.requiredAuthority]}
          {item.actingFor ? <Badge variant="info">بالإنابة</Badge> : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3">
        {item.blockedReason ? (
          <Alert variant="destructive">
            <AlertDescription>{BLOCKED[item.blockedReason] ?? item.blockedReason}</AlertDescription>
          </Alert>
        ) : null}
        {error !== null ? (
          <Alert variant="destructive">
            <AlertDescription data-testid="decision-error">{error}</AlertDescription>
          </Alert>
        ) : null}
        {isPm ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label htmlFor="decision-priority">الأولوية (قرار مدير المشروع)</Label>
              <Select
                value={priority}
                onValueChange={(v) => {
                  setPriority(v as Priority | typeof KEEP);
                }}
              >
                <SelectTrigger id="decision-priority" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={KEEP}>كما اقترحها مقدم الطلب</SelectItem>
                  <SelectItem value="URGENT">عاجل</SelectItem>
                  <SelectItem value="NORMAL">عادي</SelectItem>
                  <SelectItem value="LOW">منخفض</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="decision-budget">وسم تجاوز الميزانية</Label>
              <Select
                value={correction}
                onValueChange={(v) => {
                  setCorrection(v as 'YES' | 'NO' | typeof KEEP);
                }}
              >
                <SelectTrigger
                  id="decision-budget"
                  className="w-full"
                  data-testid="budget-correction"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={KEEP}>
                    تأكيد إجابة مقدم الطلب ({request.budgetExceeded ? 'نعم' : 'لا'})
                  </SelectItem>
                  <SelectItem value="YES">تصحيح: نعم، يتجاوز الميزانية</SelectItem>
                  <SelectItem value="NO">تصحيح: لا يتجاوز الميزانية</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                التصحيح إلى «نعم» يضيف مراحل المدير المالي والرئيس التنفيذي إن لم تكن موجودة. لا
                يحذف أي تصحيح مرحلة مطلوبة (قرار المالك OD-1).
              </p>
            </div>
          </div>
        ) : null}
        {showAck ? (
          <div className="flex items-center gap-2">
            <Checkbox
              id="decision-ack"
              checked={ack}
              onCheckedChange={(v) => {
                setAck(v === true);
              }}
            />
            <Label htmlFor="decision-ack">أقر صراحةً بتجاوز الميزانية ضمن قراري</Label>
          </div>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor="decision-comment">ملاحظة (إلزامية عند الرفض)</Label>
          <Textarea
            id="decision-comment"
            rows={2}
            maxLength={2000}
            value={comment}
            onChange={(e) => {
              setComment(e.target.value);
            }}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy || item.blockedReason === 'SUPPLIER_SUSPENDED'}
            onClick={() => void send('APPROVED')}
            data-testid="decision-approve"
          >
            اعتماد
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => void send('REJECTED')}
            data-testid="decision-reject"
          >
            رفض
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          القرار يتطلب تأكيد الهوية، ويُسجَّل بصفتك (أصيل أو بالإنابة) في سجل التدقيق.
        </p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------

export function ApprovalTimeline({ requestNo }: { requestNo: string }) {
  const timeline = useQuery({
    queryKey: approvalKeys.detail(requestNo),
    queryFn: ({ signal }) =>
      apiRequest(`/api/requests/${requestNo}/timeline`, {
        schema: RequestTimelineResponse,
        signal,
      }),
  });
  if (!timeline.data || timeline.data.cycles.length === 0) return null;
  return (
    <Card data-testid="approval-timeline">
      <CardHeader>
        <CardTitle>دورات الاعتماد</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        {[...timeline.data.cycles].reverse().map((cycle) => (
          <div key={cycle.id} className="grid gap-2 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">الدورة {cycle.cycleNo}</span>
              <Badge variant="outline">{CYCLE_STATUS[cycle.status] ?? cycle.status}</Badge>
              <span className="text-muted-foreground">
                <Amount value={cycle.amountSnapshot} /> · {cycle.policyCode} {cycle.policyVersion} ·{' '}
                <DateTime value={cycle.startedAt} />
              </span>
            </div>
            <ol className="grid gap-2">
              {cycle.steps.map((step) => (
                <li
                  key={step.id}
                  className="grid gap-1 border-s-2 ps-3 text-sm"
                  data-testid="timeline-step"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">
                      {step.stepOrder}. {AUTHORITY_LABELS[step.requiredAuthority]}
                    </span>
                    <Badge variant={STEP_STATUS[step.status]?.variant ?? 'neutral'}>
                      {STEP_STATUS[step.status]?.label ?? step.status}
                    </Badge>
                    {cycle.steps.some((o) => o.id !== step.id && o.stage === step.stage) ? (
                      <Badge variant="info" data-testid="joint-step">
                        اعتماد مشترك (الرئيس التنفيذي ونائبه)
                      </Badge>
                    ) : null}
                    {step.addedByCorrection ? (
                      <Badge variant="warning">أُضيفت بتصحيح وسم الميزانية</Badge>
                    ) : null}
                    {step.actingForUserId ? <Badge variant="info">بالإنابة</Badge> : null}
                  </div>
                  {step.decidedAt ? (
                    <span className="text-xs text-muted-foreground">
                      <DateTime value={step.decidedAt} /> · المعتمد{' '}
                      <bdi dir="ltr">{shortId(step.decidedBy)}</bdi>
                      {step.actingForUserId ? (
                        <>
                          {' '}
                          نيابة عن <bdi dir="ltr">{shortId(step.actingForUserId)}</bdi>
                        </>
                      ) : null}
                    </span>
                  ) : null}
                  {step.comment ? <p className="whitespace-pre-wrap">{step.comment}</p> : null}
                  {step.budgetFlagCorrection !== null ? (
                    <p className="text-xs">
                      تصحيح وسم الميزانية: {step.budgetFlagCorrection ? 'يتجاوز' : 'لا يتجاوز'}
                    </p>
                  ) : null}
                  {step.priorityDecision ? (
                    <p className="text-xs">
                      قرار الأولوية: <PriorityBadge priority={step.priorityDecision} />
                    </p>
                  ) : null}
                  {step.blockedReason && step.status === 'PENDING' ? (
                    <p className="text-xs text-destructive">{BLOCKED[step.blockedReason]}</p>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------

const BADGES: Record<string, string> = {
  URGENT: 'عاجل',
  QUOTE_EXCEPTION: 'استثناء عروض',
  BUDGET_EXCEEDED: 'تجاوز ميزانية',
  BLOCKED: 'متوقف',
  ACTING_FOR: 'بالإنابة',
};

export function ApprovalsInboxPage() {
  const inbox = useInbox();
  const queryClient = useQueryClient();
  const columns: DataTableColumn<InboxItem>[] = [
    {
      id: 'no',
      header: 'الطلب',
      cell: (i) => (
        <Link
          href={`/requests/${i.requestNo}`}
          className="font-medium text-primary hover:underline"
        >
          <bdi dir="ltr">{i.requestNo}</bdi>
        </Link>
      ),
    },
    {
      id: 'title',
      header: 'العنوان',
      className: 'min-w-48 whitespace-normal',
      cell: (i) => i.title,
    },
    { id: 'step', header: 'المرحلة', cell: (i) => AUTHORITY_LABELS[i.requiredAuthority] },
    { id: 'amount', header: 'المبلغ', align: 'end', cell: (i) => <Amount value={i.totalAmount} /> },
    { id: 'priority', header: 'الأولوية', cell: (i) => <PriorityBadge priority={i.priority} /> },
    {
      id: 'badges',
      header: 'مؤشرات',
      className: 'whitespace-normal',
      cell: (i) => (
        <span className="flex flex-wrap gap-1">
          {i.badges.map((b) => (
            <Badge key={b} variant={b === 'BLOCKED' ? 'danger' : 'outline'}>
              {BADGES[b] ?? b}
            </Badge>
          ))}
        </span>
      ),
    },
    { id: 'since', header: 'بانتظار منذ', cell: (i) => <DateTime value={i.waitingSince} /> },
  ];
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">الموافقات</h1>
        <Button
          variant="outline"
          onClick={() => void queryClient.invalidateQueries({ queryKey: approvalKeys.all })}
        >
          تحديث
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        المراحل التي تملك قرارها الآن، أصيلًا أو بتفويض ساري، مرتبة بالأولوية ثم الأقدم. لا تظهر
        طلباتك أنت (منع الاعتماد الذاتي).
      </p>
      <DataTable
        caption="صندوق الموافقات"
        columns={columns}
        rows={inbox.data?.items}
        getRowId={(i) => i.stepId}
        isLoading={inbox.isPending}
        error={inbox.error}
        emptyMessage="لا توجد مراحل بانتظار قرارك."
      />
    </div>
  );
}
