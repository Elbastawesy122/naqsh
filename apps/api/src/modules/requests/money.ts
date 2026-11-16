// Exact request arithmetic (§6.2 step 2, §15.3): the server computes every line total and the
// request total. Integers only (BigInt): quantities in thousandths, prices in halalas.
import { fromHalalas, toHalalas } from '@naqsh/policy';

/** "12.5" → 12500n thousandths (Quantity: up to 3 decimals). */
export const toThousandths = (quantity: string): bigint => {
  const [whole = '0', fraction = ''] = quantity.split('.');
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
};

/** quantity × unit price, rounded half-up to the halala. */
export const lineTotal = (quantity: string, unitPrice: string): string => {
  const product = toThousandths(quantity) * toHalalas(unitPrice); // halalas × 1000
  return fromHalalas((product + 500n) / 1000n);
};

export const sumMoney = (amounts: readonly string[]): string =>
  fromHalalas(amounts.reduce((sum, amount) => sum + toHalalas(amount), 0n));

/** Normalised quantity text as stored (numeric(14,3)), e.g. "2" → "2.000". */
export const normalizeQuantity = (quantity: string): string => {
  const thousandths = toThousandths(quantity);
  const whole = thousandths / 1000n;
  const fraction = (thousandths % 1000n).toString().padStart(3, '0');
  return `${whole.toString()}.${fraction}`;
};
