import { formatDate, formatJsonForReading, formatMoney } from '../format';

// Strip bidi control marks that ICU may insert, to compare the visible text.
const visible = (text: string | undefined) => text?.replace(/[‎‏؜]/g, '');

describe('formatMoney (F1 Money string, never a float)', () => {
  it.each([
    ['0.00', '0.00'],
    ['0.50', '0.50'],
    ['9999.99', '9,999.99'],
    ['50000.00', '50,000.00'],
    ['1234567.50', '1,234,567.50'],
    // 12 integer digits: beyond float-safe cents arithmetic, still exact.
    ['999999999999.99', '999,999,999,999.99'],
  ])('%s -> %s', (input, expected) => {
    expect(visible(formatMoney(input))).toBe(expected);
  });

  it.each(['12.5', '1,000.00', '-1.00', '01.00', 'abc', ''])('rejects "%s"', (input) => {
    expect(formatMoney(input)).toBeUndefined();
  });
});

describe('formatDate (Arabic, Gregorian, Asia/Riyadh, Latin digits)', () => {
  it('converts UTC to Riyadh (+03:00) and keeps the Gregorian calendar', () => {
    // 22:30 UTC on 14 Nov is 01:30 on 15 Nov in Riyadh.
    const text = visible(formatDate('2026-11-14T22:30:00Z', 'date'));
    expect(text).toContain('15');
    expect(text).toContain('نوفمبر');
    expect(text).toContain('2026');
    expect(text).not.toMatch(/[٠-٩]/); // no Arabic-Indic digits
  });

  it('includes the time for datetime', () => {
    const text = visible(formatDate('2026-11-15T09:30:00Z'));
    expect(text).toContain('12:30'); // 09:30Z -> 12:30 Riyadh
  });

  it('returns undefined for invalid input', () => {
    expect(formatDate('not a date')).toBeUndefined();
  });
});

describe('formatJsonForReading (settings values wrap between tokens)', () => {
  it.each([
    [[24, 48, 72], '[ 24, 48, 72 ]'],
    [{ a: 1, b: 'x y' }, '{ "a": 1, "b": "x y" }'],
    [5, '5'],
    ['text', '"text"'],
    [true, 'true'],
    [null, 'null'],
    [[], '[]'],
  ])('%j -> %s', (input, expected) => {
    expect(formatJsonForReading(input)).toBe(expected);
  });

  it('keeps newlines inside strings escaped (no spaces injected into the value)', () => {
    expect(formatJsonForReading(['a\nb'])).toBe(String.raw`[ "a\nb" ]`);
  });
});
