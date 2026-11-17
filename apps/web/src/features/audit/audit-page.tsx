'use client';

// Audit log viewer (D1, §11): read-only listing with filters (oldest first, "load more" by seq),
// chain verification and the protected export for the Auditor (step-up is handled by the shared
// re-authentication dialog). Entries show ids, never names or emails (ND-26).
import { AuditExportResponse, AuditLogPage, AuditVerifyResponse } from '@naqsh/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateTime } from '@/components/ui/date-time';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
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
import { formErrorsFrom } from '@/lib/forms/server-errors';
import { createQueryKeys } from '@/lib/query/keys';
import { usePermissions } from '@/lib/query/use-permissions';

const auditKeys = createQueryKeys('audit');
type Verify = z.output<typeof AuditVerifyResponse>;

const ACTOR_LABELS: Record<string, string> = {
  PRINCIPAL: 'أصيل',
  DELEGATE: 'بالإنابة',
  SYSTEM: 'النظام',
  INTEGRATION: 'تكامل',
};

const saveFile = (name: string, content: string, type: string) => {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
};

function ExportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [fromSeq, setFromSeq] = useState('');
  const [toSeq, setToSeq] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setError(null);
    setBusy(true);
    try {
      const result = await apiRequest('/api/audit-logs/export', {
        method: 'POST',
        body: {
          reason,
          ...(fromSeq ? { fromSeq: Number(fromSeq) } : {}),
          ...(toSeq ? { toSeq: Number(toSeq) } : {}),
        },
        schema: AuditExportResponse,
      });
      const stem = `audit-${result.manifest.fromSeq}-${result.manifest.toSeq}`;
      saveFile(`${stem}.csv`, result.csv, 'text/csv;charset=utf-8');
      saveFile(
        `${stem}.manifest.json`,
        JSON.stringify(result.manifest, null, 2),
        'application/json',
      );
      onClose();
    } catch (caught) {
      const issues = formErrorsFrom(caught);
      setError(issues.fields[0]?.message ?? issues.form);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent data-testid="audit-export">
        <DialogHeader>
          <DialogTitle>تصدير سجل التدقيق</DialogTitle>
          <DialogDescription>
            ملف CSV مع ملف بيان يتضمن هويتك والوقت ونطاق القيود وبصمة SHA-256. التصدير نفسه يُسجل.
          </DialogDescription>
        </DialogHeader>
        {error !== null ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor="audit-from">من القيد (اختياري)</Label>
            <Input
              id="audit-from"
              dir="ltr"
              inputMode="numeric"
              value={fromSeq}
              onChange={(e) => {
                setFromSeq(e.target.value.replace(/\D/g, ''));
              }}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="audit-to">إلى القيد (اختياري)</Label>
            <Input
              id="audit-to"
              dir="ltr"
              inputMode="numeric"
              value={toSeq}
              onChange={(e) => {
                setToSeq(e.target.value.replace(/\D/g, ''));
              }}
            />
          </div>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="audit-reason">سبب التصدير</Label>
          <Textarea
            id="audit-reason"
            rows={2}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </div>
        <DialogFooter>
          <Button disabled={busy || reason.trim() === ''} onClick={() => void run()}>
            {busy ? 'جارٍ التصدير…' : 'تصدير'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AuditPage() {
  const { can } = usePermissions();
  const [draft, setDraft] = useState({ entityType: '', entityId: '', actorUserId: '' });
  const [filters, setFilters] = useState(draft);
  const [verify, setVerify] = useState<Verify | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v.trim() !== ''));
  const log = useInfiniteQuery({
    queryKey: auditKeys.list(params),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      apiRequest('/api/audit-logs', {
        query: { ...params, limit: 100, ...(pageParam ? { afterSeq: pageParam } : {}) },
        schema: AuditLogPage,
        signal,
      }),
    getNextPageParam: (last) => last.nextAfterSeq,
  });
  const rows = log.data?.pages.flatMap((p) => p.items) ?? [];

  const runVerify = async () => {
    setVerifyError(null);
    try {
      setVerify(
        await apiRequest('/api/audit-logs/verify', { method: 'POST', schema: AuditVerifyResponse }),
      );
    } catch (caught) {
      setVerifyError(formErrorsFrom(caught).form);
    }
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">سجل التدقيق</h1>
        <div className="flex gap-2">
          {can('audit.verify') ? (
            <Button variant="outline" onClick={() => void runVerify()} data-testid="audit-verify">
              التحقق من السلسلة
            </Button>
          ) : null}
          {can('audit.export') ? (
            <Button
              onClick={() => {
                setExporting(true);
              }}
            >
              تصدير محمي
            </Button>
          ) : null}
        </div>
      </div>

      {verify !== null ? (
        <Alert variant={verify.valid ? 'default' : 'destructive'} data-testid="audit-verify-result">
          <AlertDescription>
            {verify.valid
              ? `السلسلة سليمة من القيد ${verify.checkedFromSeq} إلى ${verify.checkedToSeq}.`
              : `السلسلة غير سليمة: أول قيد مختلف رقم ${verify.firstInvalidSeq ?? '—'}. أبلغ الإدارة العليا.`}
          </AlertDescription>
        </Alert>
      ) : null}
      {verifyError !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{verifyError}</AlertDescription>
        </Alert>
      ) : null}

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setFilters(draft);
        }}
      >
        {(
          [
            ['entityType', 'نوع الكيان', 'purchase_request'],
            ['entityId', 'معرّف الكيان', ''],
            ['actorUserId', 'معرّف الفاعل', ''],
          ] as const
        ).map(([key, label, placeholder]) => (
          <div key={key} className="grid gap-1">
            <Label htmlFor={`audit-${key}`}>{label}</Label>
            <Input
              id={`audit-${key}`}
              dir="ltr"
              className="w-56"
              placeholder={placeholder}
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

      {log.isError ? (
        <Alert variant="destructive">
          <AlertDescription>تعذّر عرض السجل.</AlertDescription>
        </Alert>
      ) : null}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>#</TableHead>
            <TableHead>الوقت</TableHead>
            <TableHead>الفاعل</TableHead>
            <TableHead>العملية</TableHead>
            <TableHead>الكيان</TableHead>
            <TableHead>التغيير</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.seq} data-testid="audit-row">
              <TableCell>
                <bdi dir="ltr">{r.seq}</bdi>
              </TableCell>
              <TableCell>
                <DateTime value={r.occurredAt} />
              </TableCell>
              <TableCell>
                {ACTOR_LABELS[r.actorType] ?? r.actorType}
                {r.actorUserId ? (
                  <bdi dir="ltr" className="block text-xs text-muted-foreground">
                    {r.actorUserId.slice(0, 8)}
                  </bdi>
                ) : null}
              </TableCell>
              <TableCell>
                <bdi dir="ltr">{r.action}</bdi>
              </TableCell>
              <TableCell>
                <bdi dir="ltr" className="text-xs">
                  {r.entityType}
                  {r.entityId ? ` ${r.entityId.slice(0, 13)}` : ''}
                </bdi>
              </TableCell>
              <TableCell className="max-w-md">
                <code
                  dir="ltr"
                  className="block truncate text-xs"
                  title={JSON.stringify(r.changes)}
                >
                  {r.changes ? JSON.stringify(r.changes) : '—'}
                </code>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {log.isSuccess && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">لا توجد قيود مطابقة.</p>
      ) : null}
      {log.hasNextPage ? (
        <Button
          variant="outline"
          disabled={log.isFetchingNextPage}
          onClick={() => void log.fetchNextPage()}
        >
          تحميل المزيد
        </Button>
      ) : null}
      <ExportDialog
        open={exporting}
        onClose={() => {
          setExporting(false);
        }}
      />
    </div>
  );
}
