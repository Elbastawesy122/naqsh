// N1 client contracts for the notifications and integration endpoints (shapes from the API).
import { IntegrationEventDto, NotificationDto } from '@naqsh/contracts';
import { z } from 'zod';

import { createQueryKeys } from '@/lib/query/keys';

export const notificationKeys = createQueryKeys('notifications');

export const NotificationList = z.strictObject({
  items: z.array(NotificationDto),
  unreadCount: z.number().int().min(0),
});
export type Notification = z.output<typeof NotificationDto>;

export const IntegrationEventList = z.strictObject({
  items: z.array(IntegrationEventDto),
  counts: z.record(z.string(), z.number().int()),
});
export type IntegrationEvent = z.output<typeof IntegrationEventDto>;

export const WorkflowFailure = z.strictObject({
  id: z.uuid(),
  workflowName: z.string(),
  executionId: z.string(),
  failedNode: z.string().nullable(),
  errorMessage: z.string(),
  occurredAt: z.string(),
  acknowledgedAt: z.string().nullable(),
});
export type WorkflowFailure = z.output<typeof WorkflowFailure>;
export const WorkflowFailureList = z.strictObject({ items: z.array(WorkflowFailure) });

export const OUTBOX_STATUS_LABELS: Record<IntegrationEvent['status'], string> = {
  PENDING: 'بالانتظار',
  RETRYING: 'إعادة المحاولة',
  DISPATCHED: 'أُرسل',
  DEAD: 'فشل نهائي',
  EXPIRED: 'منتهي',
};
