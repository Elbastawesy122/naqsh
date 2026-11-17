// Reads one multipart/form-data upload (a `file` part plus text fields) with a hard byte cap.
// The body is never parsed by the global JSON parser; it is read here, stopped as soon as it
// passes the cap, and parsed by the platform's standard FormData implementation.
import type { Request } from 'express';

import { AppError } from '../../core/index.js';

export interface Upload {
  readonly fileName: string;
  readonly bytes: Buffer;
  readonly fields: Readonly<Record<string, string>>;
}

/** Room for the multipart boundaries and the text fields around the file. */
const ENVELOPE_BYTES = 64 * 1024;

const tooLarge = () =>
  new AppError('VALIDATION_FAILED', 'The file is too large.', [
    { path: 'file', message: 'حجم الملف يتجاوز الحد المسموح.' },
  ]);

/**
 * Reads at most `cap` bytes. Past the cap the rest is discarded (up to 4 × cap, so the client
 * receives the error cleanly instead of a reset connection); beyond that the socket is closed.
 */
const readCapped = async (req: Request, cap: number): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > cap * 4) {
      req.destroy();
      break;
    }
    if (total <= cap) chunks.push(chunk);
  }
  if (total > cap) throw tooLarge();
  return Buffer.concat(chunks, total);
};

export const readUpload = async (req: Request, maxFileBytes: number): Promise<Upload> => {
  const contentType = req.headers['content-type'] ?? '';
  if (!/^multipart\/form-data;\s*boundary=/i.test(contentType)) {
    throw new AppError('VALIDATION_FAILED', 'Expected a multipart upload.', [
      { path: 'file', message: 'أرفق ملفًا.' },
    ]);
  }
  const raw = await readCapped(req, maxFileBytes + ENVELOPE_BYTES);
  let form: FormData;
  try {
    const response = new Response(new Uint8Array(raw), {
      headers: { 'content-type': contentType },
    });
    // The body is already capped (5 MB + 64 KB) and buffered: the deprecation is about unbounded
    // server-side parsing, which can't happen here.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    form = await response.formData();
  } catch {
    throw new AppError('VALIDATION_FAILED', 'The upload could not be read.', [
      { path: 'file', message: 'تعذّرت قراءة الملف المرفوع.' },
    ]);
  }
  const fields: Record<string, string> = {};
  let file: File | undefined;
  for (const [name, value] of form.entries()) {
    if (typeof value === 'string') fields[name] = value;
    else if (name === 'file' && file === undefined) file = value;
    else {
      throw new AppError('VALIDATION_FAILED', 'One file per upload.', [
        { path: 'file', message: 'ملف واحد في كل مرة.' },
      ]);
    }
  }
  if (!file) {
    throw new AppError('VALIDATION_FAILED', 'No file.', [{ path: 'file', message: 'أرفق ملفًا.' }]);
  }
  return { fileName: file.name, bytes: Buffer.from(await file.arrayBuffer()), fields };
};
