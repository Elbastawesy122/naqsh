// File acceptance rules (§10.1, D-31, D-33, ND-22; scenario 16). Pure functions: no I/O.
//
// - Only PDF, DOCX, XLSX, JPG and PNG (CFG-03), identified by their content (magic bytes), and the
//   extension must agree with the content. Legacy DOC/XLS (OLE containers), executables and any
//   other archive are refused.
// - DOCX/XLSX: refused when the package holds a macro project or an executable embedded object.
// - PDF: refused when it holds JavaScript, Launch actions, embedded files, RichMedia or XFA — also
//   inside compressed streams and with #xx-escaped names — or when it is encrypted (its objects
//   can't be inspected).
// - Size: 1 byte to CFG-03.max_file_size_bytes (≤ 5 MB, also a DB CHECK). Images: bounded size.
// Virus scanning is deferred (D-33); scan_status stays NOT_SCANNED.
import { inflateSync } from 'node:zlib';

import { readZipEntries, readZipEntry, ZipError } from './zip.js';

export type FileType = 'PDF' | 'DOCX' | 'XLSX' | 'JPG' | 'PNG';

export const MIME_OF: Readonly<Record<FileType, string>> = {
  PDF: 'application/pdf',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  JPG: 'image/jpeg',
  PNG: 'image/png',
};

const EXTENSIONS: Readonly<Record<string, FileType>> = {
  pdf: 'PDF',
  docx: 'DOCX',
  xlsx: 'XLSX',
  jpg: 'JPG',
  jpeg: 'JPG',
  png: 'PNG',
};

export type RejectionCode =
  | 'EMPTY'
  | 'TOO_LARGE'
  | 'UNSUPPORTED_TYPE'
  | 'TYPE_NOT_ALLOWED'
  | 'EXTENSION_MISMATCH'
  | 'MACRO'
  | 'EMBEDDED_OBJECT'
  | 'PDF_ACTIVE_CONTENT'
  | 'PDF_ENCRYPTED'
  | 'IMAGE_TOO_LARGE'
  | 'INVALID_FILE';

export const REJECTION_MESSAGES: Readonly<Record<RejectionCode, string>> = {
  EMPTY: 'الملف فارغ.',
  TOO_LARGE: 'حجم الملف يتجاوز الحد المسموح.',
  UNSUPPORTED_TYPE: 'نوع الملف غير مسموح. المسموح: PDF وDOCX وXLSX وJPG وPNG.',
  TYPE_NOT_ALLOWED: 'نوع الملف غير مسموح حسب الإعدادات الحالية.',
  EXTENSION_MISMATCH: 'امتداد الملف لا يطابق محتواه.',
  MACRO: 'الملف يحتوي على ماكرو.',
  EMBEDDED_OBJECT: 'الملف يحتوي على كائن مدمج غير مسموح.',
  PDF_ACTIVE_CONTENT: 'ملف PDF يحتوي على محتوى نشط (JavaScript أو إجراء تشغيل أو ملفات مدمجة).',
  PDF_ENCRYPTED: 'ملف PDF مشفر أو محمي ولا يمكن فحصه.',
  IMAGE_TOO_LARGE: 'أبعاد الصورة أكبر من المسموح.',
  INVALID_FILE: 'الملف تالف أو بصيغة غير متوقعة.',
};

export type InspectionResult =
  | { readonly ok: true; readonly type: FileType; readonly mime: string }
  | { readonly ok: false; readonly code: RejectionCode };

export interface InspectionInput {
  readonly name: string;
  readonly bytes: Buffer;
  readonly allowedTypes: readonly FileType[];
  readonly maxBytes: number;
}

/** Images: at most 10,000 px per side and 50 megapixels (decompression-bomb guard). */
export const MAX_IMAGE_SIDE = 10_000;
export const MAX_IMAGE_PIXELS = 50_000_000;

const reject = (code: RejectionCode): InspectionResult => ({ ok: false, code });

const startsWith = (bytes: Buffer, signature: readonly number[]) =>
  bytes.length >= signature.length && signature.every((b, i) => bytes[i] === b);

type Container = 'PDF' | 'PNG' | 'JPG' | 'ZIP' | null;
const sniff = (bytes: Buffer): Container => {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'PDF'; // %PDF-
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'PNG';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'JPG';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return 'ZIP';
  return null; // includes OLE (D0 CF 11 E0: legacy DOC/XLS, encrypted Office), MZ, ELF, …
};

/** Lower-case extension of the original name ('' when none). */
export const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
};

// ------------------------------------------------------------------------------------------------
// OOXML
// ------------------------------------------------------------------------------------------------

const EXECUTABLE =
  /\.(exe|dll|com|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|msi|scr|jar|hta|lnk|sh|bin)$/i;
const SAFE_EMBEDDING = /\.(docx|xlsx|pptx|png|jpe?g|gif|emf|wmf|bmp|tiff?)$/i;

const inspectOoxml = (bytes: Buffer): InspectionResult | FileType => {
  let entries;
  try {
    entries = readZipEntries(bytes);
  } catch (error) {
    if (error instanceof ZipError) return reject('INVALID_FILE');
    throw error;
  }
  const names = new Set(entries.map((e) => e.name));
  const contentTypes = entries.find((e) => e.name === '[Content_Types].xml');
  if (!contentTypes) return reject('UNSUPPORTED_TYPE'); // a plain archive, not an Office file
  if (entries.some((e) => e.encrypted)) return reject('INVALID_FILE');
  const total = entries.reduce((sum, e) => sum + e.uncompressedSize, 0);
  if (total > 200_000_000) return reject('INVALID_FILE');

  for (const { name } of entries) {
    if (/(^|\/)vba(Project\.bin|Data\.xml)$/i.test(name)) return reject('MACRO');
    if (/(^|\/)activeX\//i.test(name)) return reject('EMBEDDED_OBJECT');
    if (/(^|\/)embeddings\//i.test(name) && !name.endsWith('/') && !SAFE_EMBEDDING.test(name)) {
      return reject('EMBEDDED_OBJECT');
    }
    if (EXECUTABLE.test(name)) return reject('EMBEDDED_OBJECT');
  }
  let types: string;
  try {
    types = readZipEntry(bytes, contentTypes).toString('utf8');
  } catch {
    return reject('INVALID_FILE');
  }
  if (/macroEnabled|vbaProject/i.test(types)) return reject('MACRO');

  if (names.has('word/document.xml')) return 'DOCX';
  if (names.has('xl/workbook.xml')) return 'XLSX';
  return reject('UNSUPPORTED_TYPE'); // e.g. PPTX or another OOXML/ODF package
};

// ------------------------------------------------------------------------------------------------
// PDF
// ------------------------------------------------------------------------------------------------

const ACTIVE_NAMES = /\/(JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|XFA)(?![A-Za-z0-9])/;
const MAX_INFLATED = 50_000_000;

/** Decodes #xx escapes inside PDF names, so `/J#61vaScript` reads `/JavaScript`. */
const normalizeNames = (text: string) =>
  text.replace(/\/[^\s/<>[\]()%{}]+/g, (name) =>
    name.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
  );

const inspectPdf = (bytes: Buffer): InspectionResult | null => {
  const text = bytes.toString('latin1');
  // Objects and dictionaries only: stream bodies are binary data, not PDF syntax.
  const skeleton = normalizeNames(
    text.replace(/stream\r?\n[\s\S]*?endstream/g, 'stream endstream'),
  );
  if (/\/Encrypt(?![A-Za-z0-9])/.test(skeleton)) return reject('PDF_ENCRYPTED');
  if (ACTIVE_NAMES.test(skeleton)) return reject('PDF_ACTIVE_CONTENT');
  // Dictionaries can hide inside compressed object streams (/Type /ObjStm): inflate and scan
  // those. Other streams (images, fonts, page content) hold no action dictionaries and are skipped,
  // so random binary data can't cause a false match.
  let inflated = 0;
  const stream = /stream\r?\n/g;
  for (let match = stream.exec(text); match !== null; match = stream.exec(text)) {
    const start = match.index + match[0].length;
    const end = text.indexOf('endstream', start);
    if (end < 0) break;
    stream.lastIndex = end;
    const header = text.slice(Math.max(0, text.lastIndexOf('obj', match.index)), match.index);
    if (!/\/Type\s*\/ObjStm(?![A-Za-z0-9])/.test(normalizeNames(header))) continue;
    let decoded: Buffer;
    try {
      decoded = inflateSync(bytes.subarray(start, end), {
        maxOutputLength: MAX_INFLATED - inflated,
      });
    } catch {
      continue; // not Flate, or images/fonts with other filters: nothing to read as text
    }
    inflated += decoded.length;
    if (ACTIVE_NAMES.test(normalizeNames(decoded.toString('latin1')))) {
      return reject('PDF_ACTIVE_CONTENT');
    }
    if (inflated >= MAX_INFLATED) return reject('INVALID_FILE');
  }
  return null;
};

// ------------------------------------------------------------------------------------------------
// Images
// ------------------------------------------------------------------------------------------------

const pngSize = (bytes: Buffer) =>
  bytes.length >= 24 && bytes.toString('latin1', 12, 16) === 'IHDR'
    ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    : null;

const jpegSize = (bytes: Buffer) => {
  let p = 2;
  while (p + 9 < bytes.length) {
    if (bytes[p] !== 0xff) return null;
    const marker = bytes[p + 1] ?? 0;
    if (marker === 0xff) {
      p += 1;
      continue;
    }
    const length = bytes.readUInt16BE(p + 2);
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return { height: bytes.readUInt16BE(p + 5), width: bytes.readUInt16BE(p + 7) };
    if (marker === 0xd9 || marker === 0xda) return null; // end, or scan before any frame header
    p += 2 + length;
  }
  return null;
};

const inspectImage = (type: 'PNG' | 'JPG', bytes: Buffer): InspectionResult | null => {
  const size = type === 'PNG' ? pngSize(bytes) : jpegSize(bytes);
  if (!size || size.width === 0 || size.height === 0) return reject('INVALID_FILE');
  if (
    size.width > MAX_IMAGE_SIDE ||
    size.height > MAX_IMAGE_SIDE ||
    size.width * size.height > MAX_IMAGE_PIXELS
  ) {
    return reject('IMAGE_TOO_LARGE');
  }
  return null;
};

// ------------------------------------------------------------------------------------------------

export const inspectFile = (input: InspectionInput): InspectionResult => {
  const { bytes } = input;
  if (bytes.length === 0) return reject('EMPTY');
  if (bytes.length > input.maxBytes) return reject('TOO_LARGE');

  const container = sniff(bytes);
  if (container === null) return reject('UNSUPPORTED_TYPE');
  let type: FileType;
  if (container === 'ZIP') {
    const ooxml = inspectOoxml(bytes);
    if (typeof ooxml !== 'string') return ooxml;
    type = ooxml;
  } else {
    type = container;
  }

  const declared = EXTENSIONS[extensionOf(input.name)];
  if (declared === undefined) return reject('UNSUPPORTED_TYPE');
  if (declared !== type) return reject('EXTENSION_MISMATCH');
  if (!input.allowedTypes.includes(type)) return reject('TYPE_NOT_ALLOWED');

  const problem =
    type === 'PDF'
      ? inspectPdf(bytes)
      : type === 'PNG' || type === 'JPG'
        ? inspectImage(type, bytes)
        : null;
  return problem ?? { ok: true, type, mime: MIME_OF[type] };
};

/** The name kept in the database only: no path, no control characters, at most 255 characters. */
export const sanitizeFileName = (raw: string): string => {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const clean = base
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '')
    .trim();
  if (clean.length <= 255) return clean || 'file';
  const ext = extensionOf(clean);
  return `${clean.slice(0, 250 - ext.length)}.${ext}`;
};
