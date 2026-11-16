'use client';

// Purchase requests list (B1, §6.4, D-12): requests within the reader's scope, ordered by priority
// (URGENT, NORMAL, LOW) then the oldest first. Drafts are shown to their requester only.
import type { RequestStatus } from '@naqsh/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { Amount } from '@/components/ui/amount';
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
import { PriorityBadge, RequestStatusBadge } from '@/components/ui/status-badges';
import { apiRequest } from '@/lib/api';
import { REQUEST_STATUS_LABELS } from '@/lib/i18n/labels';
import { usePermissions } from '@/lib/query/use-permissions';

import { type PurchaseRequest, RequestPage, requestKeys } from './request-shared';

export function RequestsPage() {
  const { can } = usePermissions();
  const [status, setStatus] = useState<'ALL' | RequestStatus>('ALL');
  const [page, setPage] = useState(1);
  const params = { page, pageSize: 20, ...(status === 'ALL' ? {} : { status }) };
  const requests = useQuery({
    queryKey: requestKeys.list(params),
    queryFn: ({ signal }) =>
      apiRequest('/api/requests', { query: params, schema: RequestPage, signal }),
    placeholderData: keepPreviousData,
  });

  const columns: DataTableColumn<PurchaseRequest>[] = [
    {
      id: 'no',
      header: 'رقم الطلب',
      cell: (r) => (
        <Link
          href={`/requests/${r.requestNo}`}
          className="font-medium text-primary hover:underline"
        >
          <bdi dir="ltr">{r.requestNo}</bdi>
        </Link>
      ),
    },
    { id: 'title', header: 'العنوان', cell: (r) => r.title },
    { id: 'supplier', header: 'المورد', cell: (r) => r.supplier.name },
    { id: 'total', header: 'الإجمالي', cell: (r) => <Amount value={r.totalAmount} /> },
    { id: 'priority', header: 'الأولوية', cell: (r) => <PriorityBadge priority={r.priority} /> },
    { id: 'status', header: 'الحالة', cell: (r) => <RequestStatusBadge status={r.status} /> },
    {
      id: 'created',
      header: 'تاريخ الإنشاء',
      cell: (r) => <DateTime value={r.createdAt} dateStyle="date" />,
    },
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">طلبات الشراء</h1>
        <div className="flex flex-wrap gap-2">
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value as typeof status);
              setPage(1);
            }}
          >
            <SelectTrigger className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">كل الحالات</SelectItem>
              {(Object.keys(REQUEST_STATUS_LABELS) as RequestStatus[]).map((value) => (
                <SelectItem key={value} value={value}>
                  {REQUEST_STATUS_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {can('requests.create') ? (
            <Button asChild data-testid="request-new">
              <Link href="/requests/new">طلب جديد</Link>
            </Button>
          ) : null}
        </div>
      </div>
      <DataTable
        caption="طلبات الشراء"
        columns={columns}
        rows={requests.data?.items}
        getRowId={(r) => r.id}
        isLoading={requests.isPending}
        error={requests.error}
        emptyMessage="لا توجد طلبات."
        {...(requests.data
          ? {
              pagination: {
                page: requests.data.page,
                pageSize: requests.data.pageSize,
                total: requests.data.total,
                onPageChange: setPage,
              },
            }
          : {})}
      />
    </div>
  );
}
