// n8n integration API services (N1, §12.6, §12.7, ADR-N1-01). No function here changes business
// data (D-47): they only read the outbox and write delivery bookkeeping.
import { createHash, randomBytes } from 'node:crypto';

import {
  ClaimDeliveryResponse,
  type DeliveryResultRequest,
  EventEnvelope,
  INTEGRATION_KEY_PATTERN,
  type IntegrationScope,
} from '@naqsh/contracts';
import type { z } from 'zod';

import { AppError, type Db } from '../../core/index.js';

/** A claim older than this is treated as abandoned (the WF-01 run died) and may be re-claimed. */
export const CLAIM_LEASE_MS = 2 * 60_000;

export const hashIntegrationKey = (key: string): string =>
  createHash('sha256').update(key, 'utf8').digest('hex');

/** A new service key. Only its hash is stored; the key itself is shown once. */
export const generateIntegrationKey = (): string => `nqk_${randomBytes(32).toString('base64url')}`;

export interface IntegrationClientRef {
  readonly id: string;
  readonly name: string;
}

/**
 * Bearer service key → active client holding `scope`. 401 for a missing, malformed, unknown or
 * revoked key; 403 for a valid key without the scope.
 */
export const authenticateIntegration = async (
  db: Db,
  authorization: string | undefined,
  scope: IntegrationScope,
): Promise<IntegrationClientRef> => {
  const match = /^Bearer (\S+)$/.exec(authorization ?? '');
  const key = match?.[1];
  if (!key || !INTEGRATION_KEY_PATTERN.test(key)) throw new AppError('UNAUTHENTICATED');
  const client = await db.integrationClient.findUnique({
    where: { keyHash: hashIntegrationKey(key) },
    select: { id: true, name: true, scopes: true, revokedAt: true },
  });
  if (!client || client.revokedAt) throw new AppError('UNAUTHENTICATED');
  if (!client.scopes.includes(scope)) throw new AppError('FORBIDDEN');
  return { id: client.id, name: client.name };
};

export const createIntegrationClient = async (
  db: Db,
  input: { name: string; scopes: readonly IntegrationScope[] },
): Promise<{ id: string; key: string }> => {
  const key = generateIntegrationKey();
  const created = await db.integrationClient.create({
    data: { name: input.name, keyHash: hashIntegrationKey(key), scopes: [...input.scopes] },
    select: { id: true },
  });
  return { id: created.id, key };
};

type ClaimResponse = z.infer<typeof ClaimDeliveryResponse>;

/**
 * Claims the email delivery of one event to one recipient (§12.7). The recipient must be one the
 * backend put on the stored event. Outcomes:
 *  - first claim, or a FAILED / abandoned one → `claimed` with the authoritative content;
 *  - already SENT → `already_sent` (WF-01 skips);
 *  - a live claim by another run → 409 STATE_CONFLICT (WF-01 fails, the backend retries later).
 */
export const claimDelivery = async (
  db: Db,
  input: { eventId: string; recipientUserId: string },
  now: Date,
): Promise<ClaimResponse> => {
  const event = await db.outboxEvent.findUnique({
    where: { eventId: input.eventId },
    select: { eventId: true, status: true, payload: true },
  });
  if (!event) throw new AppError('NOT_FOUND');
  if (event.status === 'EXPIRED') throw new AppError('STATE_CONFLICT');
  const envelope = EventEnvelope.parse(event.payload);
  const recipient = envelope.recipients.find((r) => r.user_id === input.recipientUserId);
  if (!recipient) throw new AppError('NOT_FOUND');

  const key = {
    deliveryKey: event.eventId,
    recipient: recipient.user_id,
    channel: 'EMAIL',
  } as const;
  await db.notificationDelivery.createMany({
    data: [{ ...key, claimedAt: now }],
    skipDuplicates: true,
  });
  // Take over a FAILED or abandoned claim atomically; a fresh insert above already matches.
  const leaseCutoff = new Date(now.getTime() - CLAIM_LEASE_MS);
  await db.notificationDelivery.updateMany({
    where: {
      ...key,
      OR: [{ status: 'FAILED' }, { status: 'CLAIMED', claimedAt: { lt: leaseCutoff } }],
    },
    data: { status: 'CLAIMED', claimedAt: now, lastError: null, completedAt: null },
  });
  const delivery = await db.notificationDelivery.findUniqueOrThrow({
    where: { deliveryKey_recipient_channel: key },
    select: { id: true, status: true, claimedAt: true },
  });
  if (delivery.status === 'SENT') return { status: 'already_sent' };
  if (delivery.claimedAt.getTime() !== now.getTime()) throw new AppError('STATE_CONFLICT');

  return ClaimDeliveryResponse.parse({
    status: 'claimed',
    delivery_id: delivery.id,
    recipient: { name: recipient.name, email: recipient.email },
    event: {
      event_id: envelope.event_id,
      event_type: envelope.event_type,
      event_version: envelope.event_version,
      priority: envelope.priority,
      links: envelope.links,
      data: envelope.data,
    },
  });
};

/** Records the provider outcome of a claimed delivery. Repeating the same SENT result is a no-op. */
export const recordDeliveryResult = async (
  db: Db,
  deliveryId: string,
  result: z.infer<typeof DeliveryResultRequest>,
  now: Date,
): Promise<void> => {
  const delivery = await db.notificationDelivery.findUnique({
    where: { id: deliveryId },
    select: { status: true, providerMessageId: true },
  });
  if (!delivery) throw new AppError('NOT_FOUND');
  if (delivery.status === 'SENT') {
    if (result.status === 'sent' && result.provider_message_id === delivery.providerMessageId)
      return;
    throw new AppError('STATE_CONFLICT');
  }
  await db.notificationDelivery.update({
    where: { id: deliveryId },
    data:
      result.status === 'sent'
        ? {
            status: 'SENT',
            providerMessageId: result.provider_message_id,
            completedAt: now,
            lastError: null,
          }
        : { status: 'FAILED', lastError: result.error, completedAt: now },
  });
};
