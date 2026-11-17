'use client';

// Admin integration screen (N1, §8.2, `integration.manage`): outbox events and their delivery
// state, resending DEAD events (audited), and n8n workflow failures (recorded by WF-04, N2).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateTime } from '@/components/ui/date-time';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';

import {
  type IntegrationEvent,
  IntegrationEventList,
  notificationKeys,
  OUTBOX_STATUS_LABELS,
  type WorkflowFailure,
  WorkflowFailureList,
} from './api';

const STATUS_VARIANT: Record<IntegrationEvent['status'], BadgeVariant> = {
  PENDING: 'info',
  RETRYING: 'warning',
  DISPATCHED: 'success',
  DEAD: 'danger',
  EXPIRED: 'neutral',
};
const FILTERS = ['ALL', 'DEAD', 'RETRYING', 'PENDING', 'DISPATCHED', 'EXPIRED'] as const;
type Filter = (typeof FILTERS)[number];

export function IntegrationPage() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>('DEAD');
  const [notice, setNotice] = useState<string | null>(null);
  const events = useQuery({
    queryKey: notificationKeys.list({ kind: 'events', filter }),
    queryFn: ({ signal }) =>
      apiRequest(
        `/api/integration/events?limit=200${filter === 'ALL' ? '' : `&status=${filter}`}`,
        {
          schema: IntegrationEventList,
          signal,
        },
      ),
  });
  const failures = useQuery({
    queryKey: notificationKeys.list({ kind: 'failures' }),
    queryFn: ({ signal }) =>
      apiRequest('/api/integration/failures?acknowledged=false', {
        schema: WorkflowFailureList,
        signal,
      }),
  });
  const run = (path: string, body?: object) => {
    setNotice(null);
    apiRequest(path, { method: 'POST', ...(body ? { body } : {}) })
      .then(() => queryClient.invalidateQueries({ queryKey: notificationKeys.all }))
      .catch((error: unknown) => {
        setNotice(formErrorsFrom(error).form);
      });
  };

  const eventColumns: DataTableColumn<IntegrationEvent>[] = [
    { id: 'type', header: 'نوع الحدث', cell: (e) => <code dir="ltr">{e.eventType}</code> },
    {
      id: 'status',
      header: 'الحالة',
      cell: (e) => (
        <Badge variant={STATUS_VARIANT[e.status]}>{OUTBOX_STATUS_LABELS[e.status]}</Badge>
      ),
    },
    { id: 'attempts', header: 'المحاولات', cell: (e) => e.attempts },
    {
      id: 'error',
      header: 'آخر خطأ',
      cell: (e) => (
        <span dir="ltr" className="text-xs">
          {e.lastError ?? '—'}
        </span>
      ),
    },
    { id: 'created', header: 'الوقت', cell: (e) => <DateTime value={e.createdAt} /> },
    {
      id: 'actions',
      header: <span className="sr-only">إجراءات</span>,
      align: 'end',
      cell: (e) =>
        e.status === 'DEAD' ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              run(`/api/integration/events/${e.eventId}/resend`);
            }}
          >
            إعادة الإرسال
          </Button>
        ) : null,
    },
  ];
  const failureColumns: DataTableColumn<WorkflowFailure>[] = [
    { id: 'wf', header: 'الـ Workflow', cell: (f) => f.workflowName },
    { id: 'node', header: 'العقدة', cell: (f) => f.failedNode ?? '—' },
    {
      id: 'msg',
      header: 'الخطأ',
      cell: (f) => (
        <span dir="ltr" className="text-xs">
          {f.errorMessage}
        </span>
      ),
    },
    { id: 'at', header: 'الوقت', cell: (f) => <DateTime value={f.occurredAt} /> },
    {
      id: 'ack',
      header: <span className="sr-only">إجراءات</span>,
      align: 'end',
      cell: (f) => (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            run(`/api/integration/failures/${f.id}/acknowledge`, {});
          }}
        >
          تم الاطلاع
        </Button>
      ),
    },
  ];
  const counts = events.data?.counts ?? {};

  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-bold">التكامل مع n8n</h1>
      {notice !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}
      <section className="grid gap-3" aria-labelledby="events-heading">
        <h2 id="events-heading" className="text-lg font-semibold">
          أحداث الإشعارات
        </h2>
        <div className="flex flex-wrap gap-2" role="group" aria-label="تصفية حسب الحالة">
          {FILTERS.map((f) => (
            <Button
              key={f}
              size="sm"
              variant={filter === f ? 'default' : 'outline'}
              aria-pressed={filter === f}
              onClick={() => {
                setFilter(f);
              }}
            >
              {f === 'ALL' ? 'الكل' : OUTBOX_STATUS_LABELS[f]}
              {f !== 'ALL' && counts[f] !== undefined ? ` (${String(counts[f])})` : ''}
            </Button>
          ))}
        </div>
        <DataTable
          caption="أحداث الإشعارات"
          columns={eventColumns}
          rows={events.data?.items}
          getRowId={(e) => e.eventId}
          isLoading={events.isPending}
          error={events.error}
          emptyMessage="لا توجد أحداث بهذه الحالة."
        />
      </section>
      <section className="grid gap-3" aria-labelledby="failures-heading">
        <h2 id="failures-heading" className="text-lg font-semibold">
          إخفاقات الـ Workflows غير المُطّلع عليها
        </h2>
        <DataTable
          caption="إخفاقات الـ Workflows"
          columns={failureColumns}
          rows={failures.data?.items}
          getRowId={(f) => f.id}
          isLoading={failures.isPending}
          error={failures.error}
          emptyMessage="لا توجد إخفاقات مفتوحة."
        />
      </section>
    </div>
  );
}
