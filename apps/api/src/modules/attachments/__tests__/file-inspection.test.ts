// B2 unit tests: §10.1 file checks with synthetic harmless and crafted-malicious samples
// (scenario 16: fake extension, macro, PDF with JavaScript, oversize).
import {
  type FileType,
  inspectFile,
  MAX_IMAGE_SIDE,
  sanitizeFileName,
} from '../file-inspection.js';
import {
  binaryImageStream,
  docx,
  exe,
  jpeg,
  legacyDoc,
  objectStream,
  pdf,
  png,
  xlsx,
  zip,
} from './samples.js';

const ALL: FileType[] = ['PDF', 'DOCX', 'XLSX', 'JPG', 'PNG'];
const check = (name: string, bytes: Buffer, allowedTypes = ALL, maxBytes = 5 * 1024 * 1024) =>
  inspectFile({ name, bytes, allowedTypes, maxBytes });
const code = (result: ReturnType<typeof check>) => (result.ok ? 'OK' : result.code);

describe('accepted files', () => {
  it.each([
    ['quote.pdf', pdf(), 'application/pdf'],
    [
      'letter.DOCX',
      docx(),
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    ['prices.xlsx', xlsx(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['photo.jpeg', jpeg(), 'image/jpeg'],
    ['photo.jpg', jpeg(), 'image/jpeg'],
    ['scan.png', png(), 'image/png'],
  ])('%s', (name, bytes, mime) => {
    expect(check(name, bytes)).toMatchObject({ ok: true, mime });
  });

  it('a DOCX with an embedded spreadsheet (chart data) or image is fine', () => {
    const bytes = docx({
      'word/embeddings/Microsoft_Excel_Worksheet.xlsx': xlsx(),
      'word/media/image1.png': png(),
    });
    expect(code(check('report.docx', bytes))).toBe('OK');
  });

  it('a stored (uncompressed) OOXML package is read too', () => {
    const bytes = zip(
      {
        '[Content_Types].xml': '<Types/>',
        'word/document.xml': '<w:document/>',
      },
      false,
    );
    expect(code(check('a.docx', bytes))).toBe('OK');
  });

  it('binary image data containing "/JS" bytes is not mistaken for an action', () => {
    expect(code(check('scan.pdf', pdf('', [binaryImageStream()])))).toBe('OK');
  });
});

describe('scenario 16: dangerous files are refused', () => {
  it('fake extension: an executable named .pdf, a PDF named .png, an XLSX named .docx', () => {
    expect(code(check('invoice.pdf', exe()))).toBe('UNSUPPORTED_TYPE');
    expect(code(check('photo.png', pdf()))).toBe('EXTENSION_MISMATCH');
    expect(code(check('letter.docx', xlsx()))).toBe('EXTENSION_MISMATCH');
    expect(code(check('quote', pdf()))).toBe('UNSUPPORTED_TYPE');
    expect(code(check('quote.exe', pdf()))).toBe('UNSUPPORTED_TYPE');
  });

  it('legacy DOC/XLS (OLE containers) and plain archives', () => {
    expect(code(check('old.doc', legacyDoc()))).toBe('UNSUPPORTED_TYPE');
    expect(code(check('old.xls', legacyDoc()))).toBe('UNSUPPORTED_TYPE');
    expect(code(check('files.docx', zip({ 'a.txt': 'x' })))).toBe('UNSUPPORTED_TYPE');
    expect(code(check('broken.docx', Buffer.from('PK\x03\x04garbage', 'latin1')))).toBe(
      'INVALID_FILE',
    );
  });

  it('macros: vbaProject.bin, vbaData.xml, or a macro-enabled content type', () => {
    expect(code(check('m.docx', docx({ 'word/vbaProject.bin': 'x' })))).toBe('MACRO');
    expect(code(check('m.xlsx', xlsx({ 'xl/vbaProject.bin': 'x' })))).toBe('MACRO');
    expect(code(check('m.docx', docx({ 'word/vbaData.xml': '<x/>' })))).toBe('MACRO');
    expect(
      code(check('m.docx', docx({}, 'application/vnd.ms-word.document.macroEnabled.main+xml'))),
    ).toBe('MACRO');
  });

  it('executable embedded objects and ActiveX', () => {
    expect(code(check('e.docx', docx({ 'word/embeddings/oleObject1.bin': 'x' })))).toBe(
      'EMBEDDED_OBJECT',
    );
    expect(code(check('e.xlsx', xlsx({ 'xl/embeddings/payload.exe': 'MZ' })))).toBe(
      'EMBEDDED_OBJECT',
    );
    expect(code(check('e.docx', docx({ 'word/activeX/activeX1.xml': '<x/>' })))).toBe(
      'EMBEDDED_OBJECT',
    );
    expect(code(check('e.docx', docx({ 'word/media/run.js': 'x' })))).toBe('EMBEDDED_OBJECT');
  });

  it('PDF with JavaScript, Launch, embedded files, RichMedia or XFA', () => {
    for (const extra of [
      '/OpenAction << /S /JavaScript /JS (app.alert(1)) >>',
      '/AA << /O << /JS 9 0 R >> >>',
      '/OpenAction << /S /Launch /F (cmd.exe) >>',
      '/Names << /EmbeddedFiles 7 0 R >>',
      '/RichMedia 8 0 R',
      '/AcroForm << /XFA 9 0 R >>',
    ]) {
      expect(code(check('a.pdf', pdf(extra)))).toBe('PDF_ACTIVE_CONTENT');
    }
  });

  it('PDF with an escaped name or JavaScript hidden in a compressed object stream', () => {
    expect(code(check('a.pdf', pdf('/OpenAction << /S /J#61vaScript >>')))).toBe(
      'PDF_ACTIVE_CONTENT',
    );
    expect(code(check('a.pdf', pdf('', [objectStream('<< /S /JavaScript /JS (x) >>')])))).toBe(
      'PDF_ACTIVE_CONTENT',
    );
  });

  it('encrypted PDF (contents cannot be inspected)', () => {
    expect(code(check('a.pdf', pdf('/Encrypt 9 0 R')))).toBe('PDF_ENCRYPTED');
  });

  it('size: empty and over the limit', () => {
    expect(code(check('a.pdf', Buffer.alloc(0)))).toBe('EMPTY');
    const bytes = pdf();
    expect(code(check('a.pdf', bytes, ALL, bytes.length - 1))).toBe('TOO_LARGE');
    expect(code(check('a.pdf', bytes, ALL, bytes.length))).toBe('OK');
  });

  it('images: oversized dimensions and unreadable headers', () => {
    expect(code(check('big.png', png(MAX_IMAGE_SIDE + 1, 10)))).toBe('IMAGE_TOO_LARGE');
    expect(code(check('big.jpg', jpeg(9000, 9000)))).toBe('IMAGE_TOO_LARGE');
    expect(code(check('bad.png', png().subarray(0, 12)))).toBe('INVALID_FILE');
    expect(code(check('bad.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xd9])))).toBe('INVALID_FILE');
  });

  it('a type removed from CFG-03 is refused', () => {
    expect(code(check('scan.png', png(), ['PDF']))).toBe('TYPE_NOT_ALLOWED');
  });
});

describe('file names', () => {
  it('keeps only the base name, without control or bidi-override characters', () => {
    expect(sanitizeFileName('C:\\Users\\x\\عرض سعر.pdf')).toBe('عرض سعر.pdf');
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
    expect(sanitizeFileName('a\u0000b.pdf')).toBe('ab.pdf');
    expect(sanitizeFileName('')).toBe('file');
    const long = sanitizeFileName(`${'x'.repeat(300)}.pdf`);
    expect(long.length).toBeLessThanOrEqual(255);
    expect(long.endsWith('.pdf')).toBe(true);
  });
});
