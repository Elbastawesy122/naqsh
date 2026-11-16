'use client';

// Review flags (B1, §5.4): possible split, duplicate or related requests, worded neutrally. They
// never block a request. The Finance Manager closes each with "reviewed, no issue" or "needs
// follow-up" and a note; the decision is audited. Senior Management and the Auditor can read.
import { ReviewFlagDto } from '@naqsh/contracts';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { ReasonDialog, useDialogTarget } from '@/components/shared/reason-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { apiRequest } from '@/lib/api';
import { usePermissions } from '@/lib/query/use-permissions';

import {
  FLAG_STATUS_LABELS,
  FLAG_TYPE_LABELS,
  FlagPage,
  type ReviewFlag,
  requestKeys,
} from './request-shared';

type Decision = 'NO_ISSUE' | 'FOLLOW_UP';

const describe = (flag: ReviewFlag): string => {
  const i = flag.indicators;
  const parts: string[] = [];
  if (typeof i['similarity'] === 'number') {
    parts.push(`تشابه الأوصاف ${Math.round(i['similarity'] * 100).toString()}٪`);
  }
  if (typeof i['amountDifference'] === 'string') {
    parts.push(`فرق المبلغ ${i['amountDifference']} ر.س`);
  }
  if (Array.isArray(i['crossings'])) {
    for (const crossing of i['crossings'] as { groupTotal?: unknown }[]) {
      if (typeof crossing.groupTotal === 'string') {
        parts.push(`مجموع الطلبات ${crossing.groupTotal} ر.س`);
      }
    }
  }
  if (typeof i['windowDays'] === 'number') parts.push(`خلال ${i['windowDays'].toString()} يومًا`);
  return parts.join(' · ');
};

export function ReviewFlagsPage() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const [status, setStatus] = useState<'ALL' | ReviewFlag['status']>('OPEN');
  const [page, setPage] = useState(1);
  const dialog = useDialogTarget<{ flag: ReviewFlag; decision: Decision }>();
  const params = { page, pageSize: 20, ...(status === 'ALL' ? {} : { status }) };
  const flags = useQuery({
    queryKey: [...requestKeys.all, 'flags', params],
    queryFn: ({ signal }) =>
      apiRequest('/api/review-flags', { query: params, schema: FlagPage, signal }),
    placeholderData: keepPreviousData,
  });

  const columns: DataTableColumn<ReviewFlag>[] = [
    {
      id: 'type',
      header: 'المؤشر',
      cell: (f) => (
        <span className="flex items-center gap-2">
          {FLAG_TYPE_LABELS[f.type]}
          <Badge variant={f.score === 'HIGH' ? 'warning' : 'neutral'}>
            {f.score === 'HIGH' ? 'درجة مرتفعة' : 'درجة متوسطة'}
          </Badge>
        </span>
      ),
    },
    {
      id: 'requests',
      header: 'الطلبان',
      cell: (f) => (
        <span className="flex gap-2">
          {[f.requestNo, f.relatedRequestNo].map((no) => (
            <Link key={no} href={`/requests/${no}`} className="text-primary hover:underline">
              <bdi dir="ltr">{no}</bdi>
            </Link>
          ))}
        </span>
      ),
    },
    { id: 'evidence', header: 'الأدلة', cell: (f) => describe(f) || '—' },
    { id: 'created', header: 'التاريخ', cell: (f) => <DateTime value={f.createdAt} /> },
    {
      id: 'status',
      header: 'الحالة',
      cell: (f) => <span title={f.reviewNote ?? undefined}>{FLAG_STATUS_LABELS[f.status]}</span>,
    },
    {
      id: 'actions',
      header: <span className="sr-only">إجراءات</span>,
      align: 'end',
      cell: (f) =>
        f.status === 'OPEN' && can('review_flags.review') ? (
          <span className="flex justify-end gap-2">
            <Button
              size="sm"
              onClick={() => {
                dialog.open({ flag: f, decision: 'NO_ISSUE' });
              }}
            >
              لا ملاحظة
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                dialog.open({ flag: f, decision: 'FOLLOW_UP' });
              }}
            >
              يحتاج متابعة
            </Button>
          </span>
        ) : null,
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-2xl font-bold">تنبيهات المراجعة</h1>
          <p className="text-sm text-muted-foreground">
            مؤشرات آلية للمراجعة فقط؛ لا تمنع الطلب ولا تعني وجود مخالفة.
          </p>
        </div>
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus(value as typeof status);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">الكل</SelectItem>
            {(Object.keys(FLAG_STATUS_LABELS) as ReviewFlag['status'][]).map((value) => (
              <SelectItem key={value} value={value}>
                {FLAG_STATUS_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <DataTable
        caption="تنبيهات المراجعة"
        columns={columns}
        rows={flags.data?.items}
        getRowId={(f) => f.id}
        isLoading={flags.isPending}
        error={flags.error}
        emptyMessage="لا توجد تنبيهات."
        {...(flags.data
          ? {
              pagination: {
                page: flags.data.page,
                pageSize: flags.data.pageSize,
                total: flags.data.total,
                onPageChange: setPage,
              },
            }
          : {})}
      />
      <ReasonDialog
        {...dialog.props}
        title={
          dialog.target?.decision === 'FOLLOW_UP'
            ? 'إغلاق التنبيه: يحتاج متابعة'
            : 'إغلاق التنبيه: تمت المراجعة — لا ملاحظة'
        }
        description="تُسجل الملاحظة وقرارك في سجل التدقيق."
        confirmLabel="تأكيد"
        onConfirm={async (note) => {
          if (dialog.target === null) return;
          await apiRequest(`/api/review-flags/${dialog.target.flag.id}/review`, {
            method: 'POST',
            body: { status: dialog.target.decision, note },
            schema: ReviewFlagDto,
          });
          await queryClient.invalidateQueries({ queryKey: requestKeys.all });
        }}
      />
    </div>
  );
}
