'use client';

// Delegations (C2, §7.5). Request (the delegator, or an Admin on their behalf) with the signed
// document; Senior Management approves or rejects (not the delegate, step-up); the delegator or
// Senior Management ends early with a reason. Validity is computed by the API at each decision.
import { DelegationDto, LookupResponse } from '@naqsh/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { z } from 'zod';

import { ReasonDialog, useDialogTarget } from '@/components/shared/reason-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Amount } from '@/components/ui/amount';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AUTHORITY_LABELS } from '@/features/approvals/approval-panel';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';
import { createQueryKeys } from '@/lib/query/keys';
import { usePermissions } from '@/lib/query/use-permissions';

const delegationKeys = createQueryKeys('delegations');
type Delegation = z.output<typeof DelegationDto>;
const ListResponse = z.object({ items: z.array(DelegationDto) });

const STATUS: Record<
  string,
  { label: string; variant: 'neutral' | 'success' | 'danger' | 'warning' | 'info' }
> = {
  PENDING: { label: 'بانتظار الاعتماد', variant: 'warning' },
  APPROVED: { label: 'معتمد', variant: 'success' },
  REJECTED: { label: 'مرفوض', variant: 'danger' },
  ENDED_EARLY: { label: 'أُنهي مبكرًا', variant: 'neutral' },
};

interface Action {
  kind: 'reject' | 'end';
  id: string;
}

export function DelegationsPage() {
  const { userId, roles, can } = usePermissions();
  const queryClient = useQueryClient();
  const dialog = useDialogTarget<Action>();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: delegationKeys.list(),
    queryFn: ({ signal }) => apiRequest('/api/delegations', { schema: ListResponse, signal }),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: delegationKeys.all });
  const isSm = roles.includes('SENIOR_MANAGEMENT');

  const approve = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/api/delegations/${id}/approve`, { method: 'POST' });
      await refresh();
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(issues.fields[0]?.message ?? issues.form);
    }
  };

  const columns: DataTableColumn<Delegation>[] = [
    { id: 'authority', header: 'الصلاحية', cell: (d) => AUTHORITY_LABELS[d.authority] },
    {
      id: 'parties',
      header: 'المفوِّض ← المفوَّض',
      cell: (d) => (
        <bdi dir="ltr" className="text-xs">
          {d.delegatorId === userId ? 'أنت' : d.delegatorId.slice(0, 8)} →{' '}
          {d.delegateId === userId ? 'أنت' : d.delegateId.slice(0, 8)}
        </bdi>
      ),
    },
    {
      id: 'period',
      header: 'المدة',
      className: 'whitespace-normal',
      cell: (d) => (
        <span className="text-xs">
          <DateTime value={d.startsAt} /> — <DateTime value={d.endsAt} />
        </span>
      ),
    },
    {
      id: 'cap',
      header: 'سقف المبلغ',
      cell: (d) => (d.maxAmount ? <Amount value={d.maxAmount} /> : '—'),
    },
    {
      id: 'status',
      header: 'الحالة',
      cell: (d) => (
        <span className="flex flex-wrap gap-1">
          <Badge variant={STATUS[d.status]?.variant ?? 'neutral'}>{STATUS[d.status]?.label}</Badge>
          {d.effective ? <Badge variant="info">سارٍ الآن</Badge> : null}
        </span>
      ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">إجراءات</span>,
      align: 'end',
      cell: (d) => (
        <span className="flex flex-wrap justify-end gap-1">
          <Button asChild size="sm" variant="ghost">
            <a href={`/api/delegations/${d.id}/document`}>المستند</a>
          </Button>
          {d.status === 'PENDING' && isSm && d.delegateId !== userId ? (
            <>
              <Button size="sm" onClick={() => void approve(d.id)}>
                اعتماد
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  dialog.open({ kind: 'reject', id: d.id });
                }}
              >
                رفض
              </Button>
            </>
          ) : null}
          {d.status === 'APPROVED' &&
          (isSm || d.delegatorId === userId) &&
          new Date(d.endsAt) > new Date() ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                dialog.open({ kind: 'end', id: d.id });
              }}
            >
              إنهاء مبكر
            </Button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">التفويضات</h1>
        {can('delegations.request') ? (
          <Button
            onClick={() => {
              setCreating(true);
            }}
            data-testid="delegation-new"
          >
            طلب تفويض
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">
        تفويض مكتوب محدد المدة بمستند موقع، تعتمده الإدارة العليا (غير المفوَّض). يُتحقق من سريانه
        لحظة كل قرار، ويحتفظ الأصيل بصلاحيته.
      </p>
      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <DataTable
        caption="التفويضات"
        columns={columns}
        rows={list.data?.items}
        getRowId={(d) => d.id}
        isLoading={list.isPending}
        error={list.error}
        emptyMessage="لا توجد تفويضات."
      />
      {creating ? (
        <CreateDelegation
          isAdmin={roles.includes('ADMIN')}
          onClose={() => {
            setCreating(false);
          }}
          onCreated={refresh}
        />
      ) : null}
      <ReasonDialog
        {...dialog.props}
        title={dialog.target?.kind === 'reject' ? 'رفض التفويض' : 'إنهاء التفويض مبكرًا'}
        description={
          dialog.target?.kind === 'end'
            ? 'يفقد المفوَّض الصلاحية فورًا، ويُسجل السبب والوقت.'
            : undefined
        }
        destructive
        confirmLabel={dialog.target?.kind === 'reject' ? 'رفض' : 'إنهاء'}
        onConfirm={async (reason) => {
          if (!dialog.target) return;
          await apiRequest(
            `/api/delegations/${dialog.target.id}/${dialog.target.kind === 'reject' ? 'reject' : 'end'}`,
            { method: 'POST', body: { reason } },
          );
          await refresh();
        }}
      />
    </div>
  );
}

const localToIso = (value: string) => (value ? new Date(value).toISOString() : '');

function CreateDelegation({
  isAdmin,
  onClose,
  onCreated,
}: {
  isAdmin: boolean;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const users = useQuery({
    queryKey: ['delegations', 'lookup-users'],
    queryFn: ({ signal }) =>
      apiRequest('/api/delegations/candidates', { schema: LookupResponse, signal }),
  });
  const projects = useQuery({
    queryKey: ['delegations', 'lookup-projects'],
    queryFn: ({ signal }) =>
      apiRequest('/api/lookups/projects', { schema: LookupResponse, signal }),
  });
  const options = (data: z.output<typeof LookupResponse> | undefined) => data?.items ?? [];
  const file = useRef<HTMLInputElement>(null);
  const [authority, setAuthority] = useState<'PM' | 'FINANCE' | 'CEO'>('FINANCE');
  const [delegateId, setDelegateId] = useState('');
  const [delegatorId, setDelegatorId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setError(null);
    const document = file.current?.files?.[0];
    if (!document) {
      setError('المستند الموقع إلزامي.');
      return;
    }
    const form = new FormData();
    form.set('authority', authority);
    form.set('delegateId', delegateId);
    if (isAdmin && delegatorId) form.set('delegatorId', delegatorId);
    if (authority === 'PM' && projectId) form.set('projectIds', projectId);
    if (maxAmount) form.set('maxAmount', maxAmount);
    form.set('startsAt', localToIso(startsAt));
    form.set('endsAt', localToIso(endsAt));
    form.set('file', document);
    setBusy(true);
    try {
      await apiRequest('/api/delegations', { method: 'POST', body: form });
      await onCreated();
      onClose();
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(
        issues.fields.length ? issues.fields.map((f) => f.message).join(' • ') : issues.form,
      );
    } finally {
      setBusy(false);
    }
  };

  const userOptions = options(users.data);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent data-testid="delegation-dialog">
        <DialogHeader>
          <DialogTitle>طلب تفويض</DialogTitle>
          <DialogDescription>
            يُفوَّض ما تملكه فقط، لمدة محددة لا تتجاوز الحد الأقصى، مع المستند الموقع.
          </DialogDescription>
        </DialogHeader>
        {error !== null ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor="d-authority">الصلاحية</Label>
            <Select
              value={authority}
              onValueChange={(v) => {
                setAuthority(v as 'PM' | 'FINANCE' | 'CEO');
              }}
            >
              <SelectTrigger id="d-authority" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="PM">{AUTHORITY_LABELS.PM}</SelectItem>
                <SelectItem value="FINANCE">{AUTHORITY_LABELS.FINANCE}</SelectItem>
                <SelectItem value="CEO">{AUTHORITY_LABELS.CEO}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="d-delegate">المفوَّض</Label>
            <Select value={delegateId} onValueChange={setDelegateId}>
              <SelectTrigger id="d-delegate" className="w-full">
                <SelectValue placeholder="اختر" />
              </SelectTrigger>
              <SelectContent>
                {userOptions.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {isAdmin ? (
            <div className="grid gap-1">
              <Label htmlFor="d-delegator">المفوِّض (عند التقديم نيابة عنه)</Label>
              <Select value={delegatorId} onValueChange={setDelegatorId}>
                <SelectTrigger id="d-delegator" className="w-full">
                  <SelectValue placeholder="اختر" />
                </SelectTrigger>
                <SelectContent>
                  {userOptions.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {authority === 'PM' ? (
            <div className="grid gap-1">
              <Label htmlFor="d-project">المشروع</Label>
              <Select value={projectId} onValueChange={setProjectId}>
                <SelectTrigger id="d-project" className="w-full">
                  <SelectValue placeholder="اختر" />
                </SelectTrigger>
                <SelectContent>
                  {options(projects.data).map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="grid gap-1">
            <Label htmlFor="d-start">البداية</Label>
            <Input
              id="d-start"
              type="datetime-local"
              dir="ltr"
              value={startsAt}
              onChange={(e) => {
                setStartsAt(e.target.value);
              }}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="d-end">النهاية</Label>
            <Input
              id="d-end"
              type="datetime-local"
              dir="ltr"
              value={endsAt}
              onChange={(e) => {
                setEndsAt(e.target.value);
              }}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="d-max">سقف المبلغ (اختياري)</Label>
            <Input
              id="d-max"
              dir="ltr"
              inputMode="decimal"
              placeholder="50000.00"
              value={maxAmount}
              onChange={(e) => {
                setMaxAmount(e.target.value.trim());
              }}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="d-file">المستند الموقع (PDF أو صورة)</Label>
            <Input id="d-file" ref={file} type="file" accept=".pdf,.png,.jpg,.jpeg,.docx" />
          </div>
        </div>
        <DialogFooter>
          <Button
            disabled={busy || !delegateId || !startsAt || !endsAt}
            onClick={() => void save()}
          >
            {busy ? 'جارٍ الإرسال…' : 'إرسال للاعتماد'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
