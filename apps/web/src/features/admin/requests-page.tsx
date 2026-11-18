'use client';

// Admin requests inbox (A1, §4.3, D-36, ND-10): ADMIN sees the requests it filed; SENIOR_MANAGEMENT
// sees all and decides. Approve/reject are step-up operations: the API answers REAUTH_REQUIRED and
// the shared re-authentication dialog opens automatically (§17).
import { AdminRequestDto, Page, permissionsOf, type Role } from '@naqsh/contracts';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';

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
import { ROLE_LABELS } from '@/lib/i18n/labels';
import { useSession } from '@/lib/query/use-session';

import { adminKeys } from './keys';

type AdminRequest = z.output<typeof AdminRequestDto>;
const RequestPage = Page(AdminRequestDto);

const STATUS = {
  PENDING: { label: 'بانتظار الاعتماد', variant: 'warning' },
  APPROVED: { label: 'معتمد', variant: 'success' },
  REJECTED: { label: 'مرفوض', variant: 'danger' },
} as const;

const describe = (request: AdminRequest) => {
  if (request.type === 'ROLE_GRANT') {
    const role = request.payload['role'] as Role | undefined;
    return `منح دور ${role ? ROLE_LABELS[role] : ''} لـ ${request.beneficiaryName ?? '—'}`;
  }
  if (request.type === 'ROLE_REVOCATION') {
    const role = request.payload['role'] as Role | undefined;
    return `سحب دور ${role ? ROLE_LABELS[role] : ''} من ${request.beneficiaryName ?? '—'}`;
  }
  return 'إعادة تفعيل مشروع';
};

export function AdminRequestsPage() {
  const queryClient = useQueryClient();
  const session = useSession().data;
  const canDecide = permissionsOf(session?.user.roles ?? []).includes('admin_requests.decide');
  const [status, setStatus] = useState<'ALL' | AdminRequest['status']>('PENDING');
  const [page, setPage] = useState(1);
  const approve = useDialogTarget<AdminRequest>();
  const reject = useDialogTarget<AdminRequest>();

  const params = { page, pageSize: 20, ...(status === 'ALL' ? {} : { status }) };
  const requests = useQuery({
    queryKey: adminKeys.list({ kind: 'requests', ...params }),
    queryFn: ({ signal }) =>
      apiRequest('/api/admin-requests', { query: params, schema: RequestPage, signal }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: adminKeys.all });

  const columns: DataTableColumn<AdminRequest>[] = [
    { id: 'what', header: 'الطلب', cell: describe },
    {
      id: 'reason',
      header: 'السبب',
      cell: (request) =>
        typeof request.payload['reason'] === 'string' ? request.payload['reason'] : '',
      className: 'max-w-64 truncate',
    },
    { id: 'by', header: 'مقدم الطلب', cell: (request) => request.requestedByName ?? '—' },
    { id: 'at', header: 'التاريخ', cell: (request) => <DateTime value={request.createdAt} /> },
    {
      id: 'status',
      header: 'الحالة',
      cell: (request) => (
        <Badge variant={STATUS[request.status].variant}>{STATUS[request.status].label}</Badge>
      ),
    },
    ...(canDecide
      ? [
          {
            id: 'actions',
            header: <span className="sr-only">إجراءات</span>,
            align: 'end' as const,
            cell: (request: AdminRequest) =>
              request.status === 'PENDING' ? (
                <span className="flex justify-end gap-2">
                  <Button
                    size="sm"
                    data-testid={`approve-${request.id}`}
                    onClick={() => {
                      approve.open(request);
                    }}
                  >
                    اعتماد
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      reject.open(request);
                    }}
                  >
                    رفض
                  </Button>
                </span>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">الطلبات الإدارية</h1>
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus(value as typeof status);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="PENDING">بانتظار الاعتماد</SelectItem>
            <SelectItem value="APPROVED">المعتمدة</SelectItem>
            <SelectItem value="REJECTED">المرفوضة</SelectItem>
            <SelectItem value="ALL">الكل</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <DataTable
        caption="الطلبات الإدارية"
        columns={columns}
        rows={requests.data?.items}
        getRowId={(request) => request.id}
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
      <ReasonDialog
        {...approve.props}
        title="اعتماد الطلب"
        description={approve.target ? describe(approve.target) : undefined}
        confirmLabel="اعتماد"
        optional
        onConfirm={async (reason) => {
          if (approve.target === null) return;
          await apiRequest(`/api/admin-requests/${approve.target.id}/approve`, {
            method: 'POST',
            body: reason === undefined ? {} : { reason },
          });
          await refresh();
        }}
      />
      <ReasonDialog
        {...reject.props}
        title="رفض الطلب"
        description={reject.target ? describe(reject.target) : undefined}
        confirmLabel="رفض"
        destructive
        onConfirm={async (reason) => {
          if (reject.target === null) return;
          await apiRequest(`/api/admin-requests/${reject.target.id}/reject`, {
            method: 'POST',
            body: { reason },
          });
          await refresh();
        }}
      />
    </div>
  );
}
