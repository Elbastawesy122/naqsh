// Minimal, read-only XLSX reader for the EX-10 workbook (D2). Uses B2's hardened ZIP reader; no
// dependency, nothing written to disk. Reads the first worksheet: shared strings, inline strings and
// numbers. Each cell's text is returned exactly as stored (a numeric cell keeps Excel's own digits,
// e.g. "99966.89999999999"), together with its XML type, so normalization can say what it changed.
import { readZipEntries, readZipEntry, ZipError } from '../attachments/index.js';

export interface SheetCell {
  /** Column letter, e.g. "G". */
  readonly col: string;
  /** Exactly as stored in the workbook. */
  readonly text: string;
  /** XML cell type: 's' shared string, 'inlineStr', 'str', or 'n' (number, the default). */
  readonly type: string;
}
export interface SheetRow {
  /** 1-based row number in the sheet. */
  readonly rowNo: number;
  readonly cells: Readonly<Record<string, SheetCell>>;
}
export interface Workbook {
  readonly sheetName: string;
  readonly rows: readonly SheetRow[];
}

const MAX_XML_BYTES = 20_000_000;

const decodeXml = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

const textRuns = (xml: string) =>
  [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1] ?? '')).join('');

export const readWorkbook = (buf: Buffer): Workbook => {
  const entries = readZipEntries(buf);
  const entry = (name: string) => entries.find((e) => e.name === name);
  const read = (name: string) => {
    const e = entry(name);
    return e ? readZipEntry(buf, e, MAX_XML_BYTES).toString('utf8') : '';
  };
  const workbookXml = read('xl/workbook.xml');
  if (!workbookXml) throw new ZipError('not an XLSX workbook');
  const sheetName = decodeXml(/<sheet\s[^>]*name="([^"]+)"/.exec(workbookXml)?.[1] ?? '');
  const sheetPath = entries
    .map((e) => e.name)
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort()[0];
  if (!sheetPath) throw new ZipError('workbook has no worksheet');
  const shared = [...read('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    textRuns(m[1] ?? ''),
  );
  const rows: SheetRow[] = [];
  for (const row of read(sheetPath).matchAll(/<row\s[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: Record<string, SheetCell> = {};
    for (const c of (row[2] ?? '').matchAll(
      /<c\s+r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      const col = c[1] ?? '';
      const type = /\bt="(\w+)"/.exec(c[2] ?? '')?.[1] ?? 'n';
      const inner = c[3] ?? '';
      const value = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      const text =
        type === 's'
          ? (shared[Number(value)] ?? '')
          : type === 'inlineStr'
            ? textRuns(inner)
            : decodeXml(value ?? '');
      cells[col] = { col, text, type };
    }
    rows.push({ rowNo: Number(row[1]), cells });
  }
  return { sheetName, rows };
};
