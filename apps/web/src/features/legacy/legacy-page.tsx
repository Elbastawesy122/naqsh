'use client';

// Historical data, read-only (D2, §20.1, D-54, ND-27, ND-31). Lists the imported legacy purchase
// requests with their neutral flags and verification status, next to the import batch identity
// (file name, SHA-256, row count, total). Nothing here edits a record and nothing evaluates a
// historical request against the current policy (ND-31). Suspected duplicates stay visible: the
// "تكرار محتمل" filter lists both rows of every pair for manual review (D-14).
import type { LegacyFlag, LegacyVerificationStatus } from '@naqsh/contracts';
import { LegacyRequestDto } from '@naqsh/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Amount } from '@/components/ui/amount';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { apiRequest } from '@/lib/api';
import { createQueryKeys } from '@/lib/query/keys';

export const legacyKeys = createQueryKeys('legacy');

type Flag = z.infer<typeof LegacyFlag>;
type Status = z.infer<typeof LegacyVerificationStatus>;
export type LegacyRequest = z.output<typeof LegacyRequestDto>;

/** Neutral wording (§20.1): a flag says what needs checking, never a verdict. */
export const FLAG_LABELS: Record<Flag, { label: string; variant: BadgeVariant }> = {
  DUPLICATE_CANDIDATE: { label: 'تكرار محتمل', variant: 'warning' },
  APPROVAL_EVIDENCE_INCOMPLETE: { label: 'دليل الاعتماد غير مكتمل', variant: 'warning' },
  IDENTITY_UNVERIFIED: { label: 'هوية المعتمد غير متحقق منها', variant: 'info' },
  DELEGATION_DOC_NEEDED: { label: 'يلزم مستند التفويض', variant: 'info' },
};

export const STATUS_LABELS: Record<Status, { label: string; variant: BadgeVariant }> = {
  UNVERIFIED: { label: 'غير متحقق', variant: 'neutral' },
  NEEDS_REVIEW: { label: 'يحتاج مراجعة', variant: 'warning' },
  REVIEWED: { label: 'تمت المراجعة', variant: 'success' },
};

/** GET /api/legacy/requests (legacy.routes.ts). */
const ImportBatch = z.object({
  id: z.string(),
  sourceFileName: z.string(),
  sourceSha256: z.string(),
  rowCount: z.number().int(),
  totalAmount: z.string().nullable(),
  importedAt: z.string(),
});
const LegacyListResponse = z.object({
  items: z.array(LegacyRequestDto),
  total: z.number().int().min(0),
  batch: ImportBatch.nullable(),
});

const PAGE_SIZE = 50;
const ALL = 'ALL';

export function FlagBadges({ flags }: { flags: readonly Flag[] }) {
  if (flags.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((flag) => (
        <Badge key={flag} variant={FLAG_LABELS[flag].variant}>
          {FLAG_LABELS[flag].label}
        </Badge>
      ))}
    </span>
  );
}

export function LegacyPage() {
  const [page, setPage] = useState(1);
  const [flag, setFlag] = useState<Flag | typeof ALL>(ALL);
  const [status, setStatus] = useState<Status | typeof ALL>(ALL);
  const [draftQ, setDraftQ] = useState('');
  const [q, setQ] = useState('');

  const params = {
    offset: (page - 1) * PAGE_SIZE,
    limit: PAGE_SIZE,
    ...(flag === ALL ? {} : { flag }),
    ...(status === ALL ? {} : { status }),
    ...(q === '' ? {} : { q }),
  };
  const list = useQuery({
    queryKey: legacyKeys.list(params),
    queryFn: ({ signal }) =>
      apiRequest('/api/legacy/requests', { query: params, schema: LegacyListResponse, signal }),
  });
  const batch = list.data?.batch;

  const columns: DataTableColumn<LegacyRequest>[] = [
    {
      id: 'no',
      header: 'الرقم القديم',
      cell: (r) => (
        <Link
          href={`/legacy/${r.id}`}
          className="font-medium text-primary hover:underline"
          data-testid="legacy-row-link"
        >
          <bdi dir="ltr">{r.legacyRequestNo ?? `#${String(r.sourceRowNo)}`}</bdi>
        </Link>
      ),
    },
    {
      id: 'row',
      header: 'سطر المصدر',
      cell: (r) => <bdi dir="ltr">{r.sourceRowNo}</bdi>,
    },
    {
      id: 'original',
      header: 'المبلغ كما ورد',
      className: 'max-w-48 truncate',
      cell: (r) => (
        <bdi dir="auto" title={r.originalAmountText ?? undefined}>
          {r.originalAmountText ?? '—'}
        </bdi>
      ),
    },
    {
      id: 'amount',
      header: 'المبلغ الموحد',
      align: 'end',
      cell: (r) => <Amount value={r.normalizedAmount} />,
    },
    {
      id: 'flags',
      header: 'الوسوم',
      className: 'min-w-48 whitespace-normal',
      cell: (r) => <FlagBadges flags={r.flags} />,
    },
    {
      id: 'status',
      header: 'الحالة عند الاستيراد',
      cell: (r) => (
        <Badge variant={STATUS_LABELS[r.verificationStatus].variant}>
          {STATUS_LABELS[r.verificationStatus].label}
        </Badge>
      ),
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="grid gap-1">
        <h1 className="text-2xl font-bold">البيانات التاريخية</h1>
        <p className="text-sm text-muted-foreground">
          طلبات الشراء السابقة كما وردت في ملف المصدر، للقراءة فقط. الوسوم تشير إلى ما يحتاج تحققًا
          ولا تمثل حكمًا، ولا تُقيَّم هذه الطلبات بالسياسة الحالية.
        </p>
      </div>

      {list.isSuccess && batch === null ? (
        <Alert data-testid="legacy-no-import">
          <AlertDescription>
            لم تُستورد بيانات تاريخية في هذه البيئة بعد. الاستيراد يتم بأمر تشغيلي من ملف المصدر
            المعتمد، وليس من هذه الشاشة.
          </AlertDescription>
        </Alert>
      ) : null}

      {batch ? (
        <Card data-testid="legacy-batch">
          <CardHeader>
            <CardTitle className="text-base">دفعة الاستيراد</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div className="grid gap-0.5">
                <dt className="text-muted-foreground">عدد الطلبات</dt>
                <dd className="font-semibold">
                  <bdi dir="ltr">{batch.rowCount}</bdi>
                </dd>
              </div>
              <div className="grid gap-0.5">
                <dt className="text-muted-foreground">إجمالي المبالغ الموحدة</dt>
                <dd className="font-semibold">
                  <Amount value={batch.totalAmount} />
                </dd>
              </div>
              <div className="grid gap-0.5">
                <dt className="text-muted-foreground">وقت الاستيراد</dt>
                <dd>
                  <DateTime value={batch.importedAt} />
                </dd>
              </div>
              <div className="grid min-w-0 gap-0.5">
                <dt className="text-muted-foreground">ملف المصدر</dt>
                <dd className="min-w-0">
                  <bdi dir="auto" className="block [overflow-wrap:anywhere]">
                    {batch.sourceFileName}
                  </bdi>
                  <code
                    dir="ltr"
                    className="block text-xs text-muted-foreground [overflow-wrap:anywhere]"
                    title="SHA-256"
                  >
                    {batch.sourceSha256}
                  </code>
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1">
          <Label htmlFor="legacy-flag">الوسم</Label>
          <Select
            value={flag}
            onValueChange={(value) => {
              setFlag(value as Flag | typeof ALL);
              setPage(1);
            }}
          >
            <SelectTrigger id="legacy-flag" className="w-56" data-testid="legacy-flag-filter">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>كل الوسوم</SelectItem>
              {(Object.keys(FLAG_LABELS) as Flag[]).map((value) => (
                <SelectItem key={value} value={value}>
                  {FLAG_LABELS[value].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="legacy-status">الحالة عند الاستيراد</Label>
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value as Status | typeof ALL);
              setPage(1);
            }}
          >
            <SelectTrigger id="legacy-status" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>كل الحالات</SelectItem>
              {(Object.keys(STATUS_LABELS) as Status[]).map((value) => (
                <SelectItem key={value} value={value}>
                  {STATUS_LABELS[value].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setQ(draftQ.trim());
            setPage(1);
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="legacy-q">بحث بالرقم القديم</Label>
            <Input
              id="legacy-q"
              dir="ltr"
              className="w-44"
              maxLength={100}
              placeholder="PR-0044"
              value={draftQ}
              onChange={(e) => {
                setDraftQ(e.target.value);
              }}
            />
          </div>
          <Button type="submit" variant="outline">
            بحث
          </Button>
        </form>
      </div>

      <DataTable
        caption="الطلبات التاريخية"
        columns={columns}
        rows={list.data?.items}
        getRowId={(r) => r.id}
        isLoading={list.isPending}
        error={list.error}
        emptyMessage="لا توجد طلبات مطابقة."
        {...(list.data
          ? {
              pagination: {
                page,
                pageSize: PAGE_SIZE,
                total: list.data.total,
                onPageChange: setPage,
              },
            }
          : {})}
      />
    </div>
  );
}
