// In-app notifications (§12.1: written by the backend in the business transaction, never via n8n).
// Shared by every module: "every change is recorded and notified" (A1) and the operational
// notices of later phases. Reading and marking them read are N1's endpoints.
import type { Role } from '@naqsh/contracts';

import type { Tx } from '../db/client.js';

export interface NotificationInput {
  /** `<entity>.<event>`, e.g. `user.role_granted`. */
  readonly type: string;
  /** Short Arabic text shown in the list. No sensitive details (§12.5). */
  readonly title: string;
  /** Same-origin path in the web app, e.g. `/admin/requests`. */
  readonly link?: string | null;
  readonly priority?: 'URGENT' | 'NORMAL' | 'LOW';
  readonly now: Date;
}

export const notifyUsers = async (
  tx: Tx,
  userIds: readonly string[],
  input: NotificationInput,
): Promise<number> => {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return 0;
  const result = await tx.notification.createMany({
    data: unique.map((userId) => ({
      userId,
      type: input.type,
      title: input.title.slice(0, 300),
      link: input.link ?? null,
      priority: input.priority ?? 'NORMAL',
      createdAt: input.now,
    })),
  });
  return result.count;
};

/** Ids of ACTIVE users holding any of `roles`. */
export const activeUsersWithRoles = async (tx: Tx, roles: readonly Role[]): Promise<string[]> =>
  (
    await tx.user.findMany({
      where: { status: 'ACTIVE', roles: { some: { role: { in: [...roles] } } } },
      select: { id: true },
    })
  ).map((user) => user.id);

/** Outbox event recipients (§12.5: decided by the backend only) for ACTIVE holders of `roles`. */
export const eventRecipientsWithRoles = async (
  tx: Tx,
  roles: readonly Role[],
  roleInEvent: string,
  options: { excludeUserIds?: readonly string[] } = {},
): Promise<{ user_id: string; name: string; email: string; role_in_event: string }[]> =>
  (
    await tx.user.findMany({
      where: {
        status: 'ACTIVE',
        roles: { some: { role: { in: [...roles] } } },
        ...(options.excludeUserIds ? { id: { notIn: [...options.excludeUserIds] } } : {}),
      },
      select: { id: true, fullName: true, email: true },
      orderBy: { id: 'asc' },
    })
  ).map((user) => ({
    user_id: user.id,
    name: user.fullName,
    email: user.email,
    role_in_event: roleInEvent,
  }));

/** Absolute link into the web app (event `links`, §12.5), from the first APP_ORIGINS entry. */
export const appUrl = (appOrigins: readonly string[], path: string): string =>
  new URL(path, appOrigins[0] ?? 'http://localhost:3000').toString();
