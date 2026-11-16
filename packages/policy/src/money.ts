// Exact money arithmetic for the policy rules (§5.1, §15.3): amounts are numeric(14,2) SAR decimal
// strings (F1 `Money`), compared as integer halalas with BigInt. No floating point is involved.
import { Money } from '@naqsh/contracts';

/** "1234.50" → 123450n. The input must already be a valid Money string. */
export function toHalalas(amount: string): bigint {
  return BigInt(amount.replace('.', ''));
}

/** 123450n → "1234.50". Only used for non-negative values produced by the policy itself. */
export function fromHalalas(halalas: bigint): string {
  const digits = halalas.toString().padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/** A Money amount strictly greater than zero (§6.3: the request total must be greater than zero). */
export const PositiveMoney = Money.refine((value) => toHalalas(value) > 0n, {
  message: 'Amount must be greater than zero',
});
