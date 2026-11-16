// Shared pieces of the requests feature (B1): query keys, types and the display-only total preview.
import { Page, PurchaseRequestDto, ReviewFlagDto } from '@naqsh/contracts';
import type { z } from 'zod';

import { createQueryKeys } from '@/lib/query/keys';

export const requestKeys = createQueryKeys('requests');
export type PurchaseRequest = z.output<typeof PurchaseRequestDto>;
export type ReviewFlag = z.output<typeof ReviewFlagDto>;
export const RequestPage = Page(PurchaseRequestDto);
export const FlagPage = Page(ReviewFlagDto);

const QUANTITY = /^\d{1,11}(\.\d{1,3})?$/;
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

const thousandths = (quantity: string): bigint => {
  const [whole = '0', fraction = ''] = quantity.split('.');
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
};
const halalas = (money: string): bigint => {
  const [whole = '0', fraction = ''] = money.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
};
const formatHalalas = (value: bigint): string =>
  `${(value / 100n).toString()}.${(value % 100n).toString().padStart(2, '0')}`;

/**
 * Line total as the server computes it (quantity × price, half-up to the halala), for display
 * while editing only. The server always recomputes and its value is the one stored.
 */
export const previewLineTotal = (quantity: string, unitPrice: string): string | null => {
  if (!QUANTITY.test(quantity) || !MONEY.test(unitPrice)) return null;
  return formatHalalas((thousandths(quantity) * halalas(unitPrice) + 500n) / 1000n);
};

export const previewTotal = (
  items: readonly { quantity: string; unitPrice: string }[],
): string | null => {
  let sum = 0n;
  for (const item of items) {
    const line = previewLineTotal(item.quantity, item.unitPrice);
    if (line === null) return null;
    sum += halalas(line);
  }
  return formatHalalas(sum);
};

export const FLAG_TYPE_LABELS: Record<ReviewFlag['type'], string> = {
  POSSIBLE_SPLIT: 'تجزئة محتملة عبر حد',
  POSSIBLE_DUPLICATE: 'تكرار محتمل',
  POSSIBLE_RELATED: 'ارتباط محتمل',
};
export const FLAG_STATUS_LABELS: Record<ReviewFlag['status'], string> = {
  OPEN: 'بانتظار المراجعة',
  NO_ISSUE: 'تمت المراجعة — لا ملاحظة',
  FOLLOW_UP: 'يحتاج متابعة',
};
