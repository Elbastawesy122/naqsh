// Transactional outbox writer (F2, D-48, §12.5, §12.7). Writes one `outbox_events` row through
// the caller's transaction: the event exists if and only if the business change commits. The
// sender that dispatches PENDING rows to n8n (FOR UPDATE SKIP LOCKED, retries, DEAD) is N1.
//
// The envelope is validated against the F1 event catalog (`parseEvent`) before it is stored.
// An invalid event is a programming error and aborts the transaction.
import { randomUUID } from 'node:crypto';

import { EVENTS, type EventType, parseEvent } from '@naqsh/contracts';

import type { Prisma, Tx } from '../db/client.js';

export interface EventRecipient {
  readonly user_id: string;
  readonly name: string;
  readonly email: string;
  readonly role_in_event: string;
}

export interface OutboxEventInput {
  readonly type: EventType;
  /** Event `data`, validated against the catalog schema of `type` (snake_case, §12.5). */
  readonly data: Record<string, unknown>;
  /** Always decided by the backend (§12.5). */
  readonly recipients: readonly EventRecipient[];
  /**
   * Deterministic key with a unique constraint (§12.7), e.g. `approval.reminder_due:{stepId}:{n}`.
   * Writing the same key twice stores one event.
   */
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly causationId?: string | null;
  readonly priority?: 'urgent' | 'normal' | 'low';
  readonly expiresAt?: Date | null;
  readonly dataClassification?: 'internal' | 'confidential';
  /** Absolute links into the web app; `primary` is required (§12.5). */
  readonly links: { readonly primary: string } & Readonly<Record<string, string>>;
  readonly occurredAt?: Date;
}

export interface EnqueuedEvent {
  readonly eventId: string;
  /** False when an event with the same idempotency key already existed (nothing written). */
  readonly created: boolean;
}

export const enqueueEvent = async (tx: Tx, input: OutboxEventInput): Promise<EnqueuedEvent> => {
  const eventId = randomUUID();
  const occurredAt = input.occurredAt ?? new Date();
  const expiresAt = input.expiresAt ?? null;
  const envelope = parseEvent({
    event_id: eventId,
    event_type: input.type,
    event_version: EVENTS[input.type].version,
    occurred_at: occurredAt.toISOString(),
    correlation_id: input.correlationId,
    causation_id: input.causationId ?? null,
    priority: input.priority ?? 'normal',
    expires_at: expiresAt?.toISOString() ?? null,
    data_classification: input.dataClassification ?? 'internal',
    recipients: input.recipients,
    links: input.links,
    data: input.data,
  });

  // ON CONFLICT DO NOTHING: a duplicate key must not abort the caller's transaction.
  const { count } = await tx.outboxEvent.createMany({
    data: [
      {
        eventId,
        eventType: envelope.event_type,
        eventVersion: envelope.event_version,
        idempotencyKey: input.idempotencyKey,
        payload: envelope as unknown as Prisma.InputJsonValue,
        correlationId: input.correlationId,
        expiresAt,
      },
    ],
    skipDuplicates: true,
  });
  if (count === 1) return { eventId, created: true };

  const existing = await tx.outboxEvent.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    select: { eventId: true },
  });
  if (!existing) throw new Error('Outbox insert skipped but no event holds the idempotency key');
  return { eventId: existing.eventId, created: false };
};
