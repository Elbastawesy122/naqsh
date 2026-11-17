'use client';

// Header bell (N1): unread count of the user's own in-app notifications, refreshed every minute.
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';

import { BellIcon } from '@/components/ui/icons';
import { apiRequest } from '@/lib/api';

import { NotificationList, notificationKeys } from './api';

export function NotificationBell() {
  const unread = useQuery({
    queryKey: notificationKeys.list({ bell: true }),
    queryFn: ({ signal }) =>
      apiRequest('/api/notifications?unread=true&limit=1', { schema: NotificationList, signal }),
    refetchInterval: 60_000,
  });
  const count = unread.data?.unreadCount ?? 0;
  const label = count > 0 ? `الإشعارات: ${String(count)} غير مقروءة` : 'الإشعارات';
  return (
    <Link
      href="/notifications"
      aria-label={label}
      data-testid="notification-bell"
      className="relative grid size-9 place-items-center rounded-md hover:bg-accent"
    >
      <BellIcon className="size-5" />
      {count > 0 ? (
        <span className="absolute -end-0.5 -top-0.5 min-w-5 rounded-full bg-destructive px-1 text-center text-xs leading-5 text-destructive-foreground">
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </Link>
  );
}
