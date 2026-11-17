// Operational bucket access for the backup job (D3, §19.1). Not used by the request path.
//
// Adds LIST to PUT/GET/HEAD, and DELETE restricted to one prefix: the backups bucket deletes its
// own database dumps older than the retention period (ND-24: Railway buckets have no lifecycle
// rules, T-02). The files bucket is opened without a delete prefix, so it can't delete anything.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { assertKey, type S3Options, signV4 } from './storage.js';

export interface BucketObject {
  readonly key: string;
  readonly size: number;
  readonly lastModified: Date;
}

export interface OpsBucket {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  list(prefix: string): Promise<BucketObject[]>;
  /** Only for keys under the bucket's delete prefix; throws otherwise or when none is set. */
  delete(key: string): Promise<void>;
}

const assertDeletable = (key: string, deletePrefix: string | undefined) => {
  if (deletePrefix === undefined || !key.startsWith(deletePrefix)) {
    throw new Error('Delete is not allowed for this key');
  }
};

const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const amzDateOf = (now: Date) =>
  now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

/** Values of `<tag>` elements in an S3 XML response (keys are plain ASCII here). */
const xmlValues = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) =>
    (m[1] ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
  );

export const createS3Bucket = (
  options: S3Options,
  deletePrefix?: string,
  fetchImpl: typeof fetch = fetch,
): OpsBucket => {
  const endpoint = new URL(options.endpoint);
  const host = options.forcePathStyle ? endpoint.host : `${options.bucket}.${endpoint.host}`;
  const base = options.forcePathStyle ? `/${options.bucket}` : '';

  const send = async (
    method: 'PUT' | 'GET' | 'HEAD' | 'DELETE',
    path: string,
    body?: Buffer,
    extra: Record<string, string> = {},
    query: Record<string, string> = {},
  ) => {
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
      query,
    });
    const qs = new URLSearchParams(query).toString();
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
    const url = `${endpoint.protocol}//${host}${path.split('/').map(encodeURIComponent).join('/')}${qs ? `?${qs}` : ''}`;
    return fetchImpl(url, init);
  };
  const objectPath = (key: string) => {
    assertKey(key);
    return `${base}/${key}`;
  };
  const fail = (op: string, status: number) => new Error(`Bucket ${op} failed (${String(status)})`);

  return {
    put: async (key, body, contentType) => {
      const r = await send('PUT', objectPath(key), body, { 'content-type': contentType });
      if (!r.ok) throw fail('PUT', r.status);
    },
    get: async (key) => {
      const r = await send('GET', objectPath(key));
      if (!r.ok) throw fail('GET', r.status);
      return Buffer.from(await r.arrayBuffer());
    },
    exists: async (key) => {
      const r = await send('HEAD', objectPath(key));
      if (r.status === 404) return false;
      if (!r.ok) throw fail('HEAD', r.status);
      return true;
    },
    list: async (prefix) => {
      const out: BucketObject[] = [];
      let token: string | undefined;
      do {
        const query: Record<string, string> = { 'list-type': '2', prefix };
        if (token) query['continuation-token'] = token;
        const r = await send('GET', base === '' ? '/' : base, undefined, {}, query);
        if (!r.ok) throw fail('LIST', r.status);
        const xml = await r.text();
        const contents = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(
          (m) => m[1] ?? '',
        );
        for (const item of contents) {
          out.push({
            key: xmlValues(item, 'Key')[0] ?? '',
            size: Number(xmlValues(item, 'Size')[0] ?? '0'),
            lastModified: new Date(xmlValues(item, 'LastModified')[0] ?? 0),
          });
        }
        token =
          xmlValues(xml, 'IsTruncated')[0] === 'true'
            ? xmlValues(xml, 'NextContinuationToken')[0]
            : undefined;
      } while (token);
      return out;
    },
    delete: async (key) => {
      assertDeletable(key, deletePrefix);
      const r = await send('DELETE', objectPath(key));
      if (!r.ok && r.status !== 404) throw fail('DELETE', r.status);
    },
  };
};

/** Local directory with the same contract (development, tests and the local restore drill). */
export const createFilesystemBucket = (root: string, deletePrefix?: string): OpsBucket => {
  const dir = resolve(root);
  const pathOf = (key: string) => {
    assertKey(key);
    const path = resolve(join(dir, key));
    if (!path.startsWith(dir + sep)) throw new Error('Invalid storage key');
    return path;
  };
  const walk = async (folder: string): Promise<string[]> => {
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return [];
    }
    const nested = await Promise.all(
      entries.map((e) =>
        e.isDirectory() ? walk(join(folder, e.name)) : Promise.resolve([join(folder, e.name)]),
      ),
    );
    return nested.flat();
  };
  return {
    put: async (key, body) => {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    },
    get: async (key) => readFile(pathOf(key)),
    exists: async (key) => {
      try {
        await stat(pathOf(key));
        return true;
      } catch {
        return false;
      }
    },
    list: async (prefix) => {
      const files = (await walk(dir)).filter((f) => !f.endsWith('.type'));
      const keys = files
        .map((f) => relative(dir, f).split(sep).join('/'))
        .filter((k) => k.startsWith(prefix));
      return Promise.all(
        keys.map(async (key) => {
          const info = await stat(pathOf(key));
          return { key, size: info.size, lastModified: info.mtime };
        }),
      );
    },
    delete: async (key) => {
      assertDeletable(key, deletePrefix);
      await rm(pathOf(key), { force: true });
    },
  };
};
