// Shared primitives for every contract (owned by F1).
import { z } from 'zod';

export const Uuid = z.uuid();
export type Uuid = z.infer<typeof Uuid>;

/** ISO-8601 timestamp with an explicit offset (the API always returns UTC "Z"). */
export const IsoDateTime = z.iso.datetime({ offset: true });

/**
 * Money in SAR only (D-27), as a decimal string with exactly two decimals: numeric(14,2),
 * so at most 12 integer digits. Strings avoid floating-point errors; the server computes
 * totals with Decimal (§5.1, §15.3). Totals are always VAT-inclusive (D-28).
 */
export const Money = z
  .string()
  .regex(/^(0|[1-9]\d{0,11})\.\d{2}$/, 'Amount must look like 1234.50 (max 12 digits, 2 decimals)');
export type Money = z.infer<typeof Money>;

/** Quantity: numeric(14,3), strictly positive. */
export const Quantity = z
  .string()
  .regex(/^(0|[1-9]\d{0,10})(\.\d{1,3})?$/, 'Quantity must be a decimal with at most 3 decimals')
  .refine((value) => /[1-9]/.test(value), 'Quantity must be greater than zero');

/** New request numbers (ND-30). Legacy numbers such as PR-0044 never match this. */
export const RequestNo = z
  .string()
  .regex(/^PR-\d{4}-\d{5}$/, 'Request number must be PR-YYYY-NNNNN');

/** Required free text: trimmed and not blank. */
export const RequiredText = (max = 2000) => z.string().trim().min(1).max(max);
export const OptionalText = (max = 2000) => z.string().trim().max(max).optional();

/** "Reason" fields: mandatory wherever the spec says "with a reason". */
export const Reason = RequiredText(1000);

/** Optimistic concurrency: the request version the user saw (§7.4, 409 on mismatch). */
export const Version = z.number().int().min(1);

export const PageQuery = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const Page = <T extends z.ZodType>(item: T) =>
  z.strictObject({
    items: z.array(item),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    total: z.number().int().min(0),
  });

/** Correlation id carried by every request, log line, audit entry and event (§16.1). */
export const CorrelationId = z.string().min(1).max(100);
