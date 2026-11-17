// Minimal ZIP reader for inspecting OOXML packages (DOCX, XLSX) before accepting them (§10.1).
// It reads the central directory (names, sizes, flags) and can inflate one small entry. Anything
// unusual — ZIP64, encryption, inconsistent offsets, too many entries — is reported as invalid,
// and the caller rejects the file. No entry is ever written to disk.
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly encrypted: boolean;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ENTRIES = 5000;

export class ZipError extends Error {}

export const readZipEntries = (buf: Buffer): ZipEntry[] => {
  // The end-of-central-directory record is in the last 22 + 65535 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  const size = buf.readUInt32LE(eocd + 12);
  const offset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new ZipError('ZIP64 is not supported');
  }
  if (count > MAX_ENTRIES) throw new ZipError('too many entries');
  if (offset + size > eocd) throw new ZipError('central directory out of range');

  const entries: ZipEntry[] = [];
  let p = offset;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) {
      throw new ZipError('bad central directory entry');
    }
    const flags = buf.readUInt16LE(p + 8);
    const nameLength = buf.readUInt16LE(p + 28);
    const extraLength = buf.readUInt16LE(p + 30);
    const commentLength = buf.readUInt16LE(p + 32);
    const entry: ZipEntry = {
      name: buf.toString('utf8', p + 46, p + 46 + nameLength),
      method: buf.readUInt16LE(p + 10),
      encrypted: (flags & 1) === 1,
      compressedSize: buf.readUInt32LE(p + 20),
      uncompressedSize: buf.readUInt32LE(p + 24),
      localHeaderOffset: buf.readUInt32LE(p + 42),
    };
    if (entry.localHeaderOffset >= offset) throw new ZipError('local header out of range');
    entries.push(entry);
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
};

/** Decompressed content of one entry, capped at `maxBytes`. */
export const readZipEntry = (buf: Buffer, entry: ZipEntry, maxBytes = 1_000_000): Buffer => {
  const p = entry.localHeaderOffset;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== LOCAL) throw new ZipError('bad local header');
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const end = start + entry.compressedSize;
  if (end > buf.length) throw new ZipError('entry out of range');
  const data = buf.subarray(start, end);
  if (entry.method === 0) return data.subarray(0, maxBytes);
  if (entry.method === 8) {
    try {
      return inflateRawSync(data, { maxOutputLength: maxBytes });
    } catch {
      throw new ZipError('entry does not inflate');
    }
  }
  throw new ZipError('unsupported compression');
};
