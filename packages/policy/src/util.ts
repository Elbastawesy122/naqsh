/** Locale-independent string ordering, so sorted outputs never depend on the runtime's ICU data. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True for null, undefined, or text that is empty after trimming. */
export function isBlank(text: string | null | undefined): boolean {
  return (text ?? '').trim() === '';
}
