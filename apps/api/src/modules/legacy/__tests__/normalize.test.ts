// D2 normalization rules, with the amount forms found in the EX-10 workbook (§23.6 D2 tests:
// "Unit for the normalization rules with samples from the file").
import { excelSerialToDate, halalasToMoney, matchKey, normalizeAmount } from '../normalize.js';

const money = (text: string, type = 's') => {
  const n = normalizeAmount(text, type);
  return n.halalas === null ? null : halalasToMoney(n.halalas);
};

describe('normalizeAmount', () => {
  it.each([
    ['25830', 'n', '25830.00', 'NUMBER', false],
    ['23108.8', 'n', '23108.80', 'NUMBER', false],
    ['99966.89999999999', 'n', '99966.90', 'NUMBER', false],
    ['٢٨٨٠', 's', '2880.00', 'ARABIC_DIGITS', false],
    ['٦٢٨٩٫٩٨', 's', '6289.98', 'ARABIC_DIGITS', false],
    ['3,360.00 ر.س', 's', '3360.00', 'CURRENCY_TEXT', false],
    ['110,309.60 ر.س', 's', '110309.60', 'CURRENCY_TEXT', false],
    ['21.5k', 's', '21500.00', 'K_SHORTHAND', true],
    ['8k', 's', '8000.00', 'K_SHORTHAND', true],
    ['5 ألف', 's', '5000.00', 'ALF_SHORTHAND', true],
    ['144.5 ألف', 's', '144500.00', 'ALF_SHORTHAND', true],
  ])('%s (%s) → %s', (text, type, expected, form, approximate) => {
    const n = normalizeAmount(text, type);
    expect(n.halalas === null ? null : halalasToMoney(n.halalas)).toBe(expected);
    expect(n.form).toBe(form);
    expect(n.approximate).toBe(approximate);
  });

  it('notes every change it makes, and nothing for a clean number', () => {
    expect(normalizeAmount('25830', 'n').note).toBeNull();
    expect(normalizeAmount('99966.89999999999', 'n').note).toContain('قُرّبت');
    expect(normalizeAmount('21.5k', 's').note).toContain('تقريبي');
    expect(normalizeAmount('٢٨٨٠', 's').note).toContain('أرقام هندية');
  });

  it('never guesses: unreadable text stays null with a note', () => {
    for (const text of ['', 'تقريبا 5000', '5.123.4', '1e5', 'k', '-500', '5000 دولار']) {
      const n = normalizeAmount(text, 's');
      expect(n.halalas).toBeNull();
      expect(n.form).toBe('UNREADABLE');
    }
  });

  it('is exact (no floating point drift on large sums)', () => {
    const values = ['0.10', '0.20', '0.30'].map((v) => normalizeAmount(v, 'n').halalas ?? 0n);
    expect(halalasToMoney(values.reduce((a, b) => a + b, 0n))).toBe('0.60');
    expect(money('999999999999.99', 'n')).toBe('999999999999.99');
  });
});

describe('matchKey (matching only, never stored)', () => {
  it('treats hamza forms, tatweel and a trailing dot as the same text', () => {
    expect(matchKey('مؤسسة إم 85 للألمنيوم')).toBe(matchKey('مؤسسة إم 85 للالمنيوم'));
    expect(matchKey('مؤسسة دي 52 للكهربائيات.')).toBe(matchKey('مؤسسة دي 52 للكهربائيات'));
    expect(matchKey('الأدوات  الصحيـة')).toBe(matchKey('الادوات الصحية'));
    expect(matchKey('المعتمِد')).toBe(matchKey('المعتمد'));
  });

  it('keeps different words different', () => {
    expect(matchKey('النخيل')).not.toBe(matchKey('الواحة'));
  });
});

describe('excelSerialToDate', () => {
  it('converts the workbook range', () => {
    expect(excelSerialToDate('46235')).toBe('2026-08-01');
    expect(excelSerialToDate('46324')).toBe('2026-10-29');
    expect(excelSerialToDate('abc')).toBeNull();
  });
});
