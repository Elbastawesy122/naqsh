// D2 normalization rules (§20.1 "original value next to the normalized one, with a note").
// Pure functions, exact decimal arithmetic (halalas as bigint): no floating-point drift.
//
// Amount formats found in the EX-10 workbook (120 of 299 stored as text, 5 forms):
//   number cell          25830 / 23108.8 / 99966.89999999999 (Excel binary float → 2 decimals)
//   Arabic-Indic digits  ٢٨٨٠ / ٦٢٨٩٫٩٨ (٫ is the Arabic decimal mark)
//   with currency        3,360.00 ر.س
//   k shorthand          21.5k  → 21,500.00  (rounded as written: flagged APPROXIMATE)
//   ألف shorthand        7.5 ألف → 7,500.00  (rounded as written: flagged APPROXIMATE)
// Anything else is NOT guessed: the amount stays null and the row is reported.

export type AmountForm =
  'NUMBER' | 'ARABIC_DIGITS' | 'CURRENCY_TEXT' | 'K_SHORTHAND' | 'ALF_SHORTHAND';

export interface NormalizedAmount {
  /** Halalas (1/100 SAR); null when the text can't be read without guessing. */
  readonly halalas: bigint | null;
  readonly form: AmountForm | 'UNREADABLE';
  /** Arabic note stored next to the value (null when the cell was already a clean number). */
  readonly note: string | null;
  /** True for k / ألف shorthand: the source itself is a rounded figure. */
  readonly approximate: boolean;
}

const ARABIC_INDIC = /[٠-٩]/g;
const EXTENDED_ARABIC_INDIC = /[۰-۹]/g;

const digitsToAscii = (s: string) =>
  s
    .replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x06f0));

/** "123", "123.4", "123.45" → halalas; anything else null. */
const decimalToHalalas = (s: string): bigint | null => {
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return BigInt(m[1] ?? '0') * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
};

/** A numeric cell: Excel stores binary doubles, so round half-up to 2 decimals (and say so). */
const numberCell = (text: string): NormalizedAmount => {
  const exact = decimalToHalalas(text);
  if (exact !== null) return { halalas: exact, form: 'NUMBER', note: null, approximate: false };
  const m = /^(\d{1,12})\.(\d+)$/.exec(text);
  if (!m) return unreadable(text);
  const whole = BigInt(m[1] ?? '0');
  const frac = (m[2] ?? '').padEnd(3, '0');
  let cents = whole * 100n + BigInt(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1n;
  return {
    halalas: cents,
    form: 'NUMBER',
    note: `قيمة Excel العشرية ${text} قُرّبت إلى منزلتين.`,
    approximate: false,
  };
};

const unreadable = (text: string): NormalizedAmount => ({
  halalas: null,
  form: 'UNREADABLE',
  note: `تعذّر قراءة المبلغ "${text}" دون تخمين؛ تُرك فارغًا للمراجعة.`,
  approximate: false,
});

export const normalizeAmount = (text: string, cellType: string): NormalizedAmount => {
  const original = text.trim();
  if (cellType === 'n') return numberCell(original);
  let s = digitsToAscii(original).replace(/٫/g, '.');
  const hadArabicDigits = s !== original.replace(/٫/g, '.');
  let form: AmountForm = hadArabicDigits ? 'ARABIC_DIGITS' : 'NUMBER';
  let multiplier = 1n;
  if (/\s*ر\.س$/.test(s)) {
    s = s.replace(/\s*ر\.س$/, '');
    form = 'CURRENCY_TEXT';
  }
  s = s.replace(/[٬,]/g, '').trim();
  if (/^[\d.]+\s*[kK]$/.test(s)) {
    s = s.replace(/\s*[kK]$/, '');
    multiplier = 1000n;
    form = 'K_SHORTHAND';
  } else if (/^[\d.]+\s*ألف$/.test(s)) {
    s = s.replace(/\s*ألف$/, '');
    multiplier = 1000n;
    form = 'ALF_SHORTHAND';
  }
  const base = decimalToHalalas(s.trim());
  if (base === null) return unreadable(original);
  const approximate = multiplier !== 1n;
  const notes: Record<AmountForm, string | null> = {
    NUMBER: 'نص رقمي حُوّل إلى رقم.',
    ARABIC_DIGITS: 'أرقام هندية حُوّلت إلى أرقام عربية غربية.',
    CURRENCY_TEXT: 'أزيلت فواصل الآلاف ورمز العملة.',
    K_SHORTHAND: 'اختصار k (×1000): رقم تقريبي كما كُتب في المصدر.',
    ALF_SHORTHAND: 'اختصار "ألف" (×1000): رقم تقريبي كما كُتب في المصدر.',
  };
  return { halalas: base * multiplier, form, note: notes[form], approximate };
};

export const halalasToMoney = (h: bigint): string => {
  const sign = h < 0n ? '-' : '';
  const abs = h < 0n ? -h : h;
  return `${sign}${(abs / 100n).toString()}.${(abs % 100n).toString().padStart(2, '0')}`;
};

/**
 * Text key for matching only (never stored as data): unify alef forms, drop tatweel and diacritics,
 * strip trailing punctuation, collapse spaces. Catches "الألمنيوم"/"الالمنيوم" and a trailing dot.
 */
export const matchKey = (text: string | undefined): string =>
  (text ?? '')
    .normalize('NFC')
    .replace(/[آأإٱ]/g, 'ا')
    .replace(/ـ/g, '')
    .replace(/[ً-ْ]/g, '')
    .replace(/[.۔،,;:!؟?]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Excel 1900 date serial → YYYY-MM-DD (the workbook stores dates as serials). */
export const excelSerialToDate = (serial: string): string | null => {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 1 || n > 100_000) return null;
  return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86_400_000).toISOString().slice(0, 10);
};
