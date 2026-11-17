'use client';

// In-app notifications (N1, §12.1): written by the backend in the business transaction, so they
// work even when n8n or email is down. Own notifications only (the API enforces it).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DateTime } from '@/components/ui/date-time';
import { apiRequest } from '@/lib/api';
import { formErrorsFrom } from '@/lib/forms/server-errors';

import { NotificationList, notificationKeys } from './api';

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useQuery({
    queryKey: notificationKeys.list({ unreadOnly }),
    queryFn: ({ signal }) =>
      apiRequest(`/api/notifications?limit=100${unreadOnly ? '&unread=true' : ''}`, {
        schema: NotificationList,
        signal,
      }),
  });
  const markRead = (id: string) => {
    setNotice(null);
    apiRequest(`/api/notifications/${id}/read`, { method: 'POST' })
      .then(() => queryClient.invalidateQueries({ queryKey: notificationKeys.all }))
      .catch((error: unknown) => {
        setNotice(formErrorsFrom(error).form);
      });
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">الإشعارات</h1>
        <Button
          variant="outline"
          size="sm"
          aria-pressed={unreadOnly}
          onClick={() => {
            setUnreadOnly((value) => !value);
          }}
        >
          {unreadOnly ? 'عرض الكل' : 'غير المقروءة فقط'}
        </Button>
      </div>
      {notice !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}
      {list.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{formErrorsFrom(list.error).form}</AlertDescription>
        </Alert>
      ) : null}
      {list.isPending ? <p className="text-muted-foreground">جارٍ التحميل…</p> : null}
      {list.data?.items.length === 0 ? (
        <p className="text-muted-foreground" data-testid="notifications-empty">
          لا توجد إشعارات.
        </p>
      ) : null}
      <ul className="grid gap-2" data-testid="notifications-list">
        {list.data?.items.map((n) => (
          <li
            key={n.id}
            className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3"
            data-unread={n.readAt === null}
          >
            <div className="grid gap-1">
              <div className="flex items-center gap-2">
                {n.readAt === null ? <Badge variant="info">جديد</Badge> : null}
                {n.priority === 'URGENT' ? <Badge variant="danger">عاجل</Badge> : null}
                {n.link?.startsWith('/') ? (
                  <Link href={n.link} className="font-medium underline-offset-4 hover:underline">
                    {n.title}
                  </Link>
                ) : (
                  <span className="font-medium">{n.title}</span>
                )}
              </div>
              <DateTime value={n.createdAt} className="text-xs text-muted-foreground" />
            </div>
            {n.readAt === null ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  markRead(n.id);
                }}
              >
                تعليم كمقروء
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
