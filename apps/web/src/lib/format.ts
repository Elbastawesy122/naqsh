// Amount and date formatting (F4). Pure functions, shared by the display components and tests.
//
// Decisions (documented in apps/web/README.md):
// - Locale ar-SA with Latin digits (`nu-latn`) and the Gregorian calendar (`ca-gregory`): ar-SA
//   defaults to the Umm al-Qura calendar, and request data, Excel history and policy thresholds
//   (7,500 / 50,000 / 300,000) are all Gregorian with Western digits.
// - Time zone Asia/Riyadh for every displayed timestamp (the API returns UTC "Z").
// - Money stays a decimal string end to end (F1 `Money`, numeric(14,2), SAR only). It is never
//   converted to a float: the integer part is grouped through BigInt.
import { Money } from '@naqsh/contracts';

export const LOCALE = 'ar-SA-u-nu-latn-ca-gregory';
export const TIME_ZONE = 'Asia/Riyadh';
export const CURRENCY_LABEL = 'ر.س';
export const EMPTY_VALUE = '—';

const integerFormat = new Intl.NumberFormat(LOCALE, { useGrouping: true });

/** "1234567.50" -> "1,234,567.50". Invalid input -> undefined. */
export function formatMoney(value: string): string | undefined {
  if (!Money.safeParse(value).success) return undefined;
  const [integer = '0', fraction = '00'] = value.split('.');
  return `${integerFormat.format(BigInt(integer))}.${fraction}`;
}

const dateFormat = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});

const dateTimeFormat = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

export type DateStyle = 'date' | 'datetime';

/** ISO timestamp -> Arabic Gregorian date (and time) in Riyadh. Invalid input -> undefined. */
export function formatDate(iso: string, style: DateStyle = 'datetime'): string | undefined {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return undefined;
  return (style === 'date' ? dateFormat : dateTimeFormat).format(time);
}

/**
 * JSON for reading (settings values): one space after each `,` and `:` between tokens, so long
 * lists and objects wrap at element boundaries instead of mid-number. JSON.stringify escapes
 * newlines inside strings, so every real newline it emits comes from the indentation.
 */
export function formatJsonForReading(value: unknown): string {
  // The lib typing says `string`, but JSON.stringify returns undefined for `undefined`.
  const json = JSON.stringify(value, null, 1) as string | undefined;
  return (json ?? String(value)).replace(/\n\s*/g, ' ');
}
