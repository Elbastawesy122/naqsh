// Object storage (§10.2, D-51): a private, S3-compatible Railway Storage Bucket in production and a
// local directory for development and tests.
//
// The interface has PUT, GET and HEAD only. There is deliberately no delete: the backend never
// removes objects in normal operation (§10.4, D-34, D-56). Formal disposal is a separate, disabled
// path (D3, EX-11). Uploads and downloads always pass through the backend; the browser never gets a
// bucket URL.
import { createHash, createHmac } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export interface StoredObject {
  readonly body: Buffer;
  readonly contentType: string;
}

export interface ObjectStorage {
  /** Stores bytes under a new key. Refuses to overwrite an existing key. */
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject>;
  exists(key: string): Promise<boolean>;
}

const KEY = /^[a-z0-9][a-z0-9/._-]{0,200}$/;
export const assertKey = (key: string): void => {
  if (!KEY.test(key) || key.includes('..') || key.includes('//')) {
    throw new Error('Invalid storage key');
  }
};

// ------------------------------------------------------------------------------------------------
// Local directory (development and tests). Never selected in production (config refuses it).
// ------------------------------------------------------------------------------------------------

export const createFilesystemStorage = (root: string): ObjectStorage => {
  const base = resolve(root);
  const pathOf = (key: string) => {
    assertKey(key);
    const path = resolve(join(base, key));
    if (!path.startsWith(base + sep)) throw new Error('Invalid storage key');
    return path;
  };
  return {
    put: async (key, body, contentType) => {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body, { flag: 'wx' });
      await writeFile(`${path}.type`, contentType, { flag: 'wx' });
    },
    get: async (key) => {
      const path = pathOf(key);
      return { body: await readFile(path), contentType: await readFile(`${path}.type`, 'utf8') };
    },
    exists: async (key) => {
      try {
        await stat(pathOf(key));
        return true;
      } catch {
        return false;
      }
    },
  };
};

// ------------------------------------------------------------------------------------------------
// S3-compatible bucket with AWS Signature Version 4 (Railway Storage Buckets are S3-compatible).
// Only PUT/GET/HEAD object are implemented.
// ------------------------------------------------------------------------------------------------

export interface S3Options {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Path-style (`endpoint/bucket/key`) instead of virtual-hosted (`bucket.endpoint/key`). */
  readonly forcePathStyle: boolean;
}

const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) =>
  createHmac('sha256', key).update(data).digest();

/** RFC 3986 encoding as SigV4 requires (S3 keeps `/` in object paths). */
const encodePath = (path: string) =>
  path
    .split('/')
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/');

export interface SignInput {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadHash: string;
  readonly amzDate: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Query parameters (e.g. ListObjectsV2), signed in canonical order. */
  readonly query?: Readonly<Record<string, string>>;
}

const rfc3986 = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** Canonical query string: names and values RFC 3986-encoded, sorted by name. */
export const canonicalQuery = (query: Readonly<Record<string, string>> = {}) =>
  Object.keys(query)
    .sort()
    .map((name) => `${rfc3986(name)}=${rfc3986(query[name] ?? '')}`)
    .join('&');

/** The Authorization header value for one request (SigV4, service s3). */
export const signV4 = (input: SignInput): string => {
  const headers: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v.trim()]),
    ),
    host: input.host,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': input.amzDate,
  };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name] ?? ''}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [
    input.method,
    encodePath(input.path),
    canonicalQuery(input.query),
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n');
  const date = input.amzDate.slice(0, 8);
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', input.amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${input.secretAccessKey}`, date);
  const kSigning = hmac(hmac(hmac(kDate, input.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
};

const amzDateOf = (now: Date) =>
  now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

export const createS3Storage = (
  options: S3Options,
  fetchImpl: typeof fetch = fetch,
): ObjectStorage => {
  const endpoint = new URL(options.endpoint);
  const host = options.forcePathStyle ? endpoint.host : `${options.bucket}.${endpoint.host}`;
  const pathOf = (key: string) => {
    assertKey(key);
    return options.forcePathStyle ? `/${options.bucket}/${key}` : `/${key}`;
  };

  const send = async (
    method: 'PUT' | 'GET' | 'HEAD',
    key: string,
    body?: Buffer,
    extra: Record<string, string> = {},
  ) => {
    const path = pathOf(key);
    const payloadHash = sha256Hex(body ?? '');
    const amzDate = amzDateOf(new Date());
    const authorization = signV4({
      method,
      host,
      path,
      headers: extra,
      payloadHash,
      amzDate,
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
    });
    const init: RequestInit = {
      method,
      headers: {
        ...extra,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
        authorization,
      },
    };
    if (body) init.body = new Uint8Array(body);
    return fetchImpl(`${endpoint.protocol}//${host}${encodePath(path)}`, init);
  };

  // Error texts never include the response body or credentials (§14.5 logs).
  return {
    put: async (key, body, contentType) => {
      // If-None-Match: * refuses to overwrite where the provider supports it; keys are random UUIDs.
      const response = await send('PUT', key, body, {
        'content-type': contentType,
        'if-none-match': '*',
      });
      if (!response.ok) throw new Error(`Storage PUT failed (${String(response.status)})`);
    },
    get: async (key) => {
      const response = await send('GET', key);
      if (!response.ok) throw new Error(`Storage GET failed (${String(response.status)})`);
      return {
        body: Buffer.from(await response.arrayBuffer()),
        contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      };
    },
    exists: async (key) => {
      const response = await send('HEAD', key);
      if (response.status === 404) return false;
      if (!response.ok) throw new Error(`Storage HEAD failed (${String(response.status)})`);
      return true;
    },
  };
};
