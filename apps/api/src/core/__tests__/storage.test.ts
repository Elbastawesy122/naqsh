// B2 storage layer: SigV4 signing against the AWS reference example, request shape of the S3
// client (no DELETE exists), the filesystem driver, and production configuration rules.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStorage, signV4 } from '../storage/index.js';
import { createS3Bucket } from '../storage/bucket.js';
import { canonicalQuery, createFilesystemStorage, createS3Storage } from '../storage/storage.js';

describe('SigV4', () => {
  it('matches the AWS S3 documentation example (GET Object with a Range header)', () => {
    const authorization = signV4({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      headers: { range: 'bytes=0-9' },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      amzDate: '20130524T000000Z',
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    });
    expect(authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });
});

describe('S3 client', () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    const status = init?.method === 'HEAD' ? 404 : 200;
    return Promise.resolve(
      new Response(init?.method === 'GET' ? 'hello' : null, {
        status,
        headers: { 'content-type': 'application/pdf' },
      }),
    );
  };
  const options = {
    endpoint: 'https://storage.example.test',
    region: 'auto',
    bucket: 'files',
    accessKeyId: 'AK',
    secretAccessKey: 'SK',
  };

  beforeEach(() => {
    calls.length = 0;
  });

  it('virtual-hosted PUT is signed, refuses overwrite, and carries the payload hash', async () => {
    const storage = createS3Storage({ ...options, forcePathStyle: false }, fakeFetch);
    await storage.put('attachments/abc', Buffer.from('data'), 'application/pdf');
    const [call] = calls;
    expect(call?.url).toBe('https://files.storage.example.test/attachments/abc');
    const headers = call?.init.headers as Record<string, string>;
    expect(headers['if-none-match']).toBe('*');
    expect(headers['authorization']).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\//);
    expect(headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('path-style GET and HEAD; there is no delete operation', async () => {
    const storage = createS3Storage({ ...options, forcePathStyle: true }, fakeFetch);
    const object = await storage.get('attachments/abc');
    expect(object.body.toString()).toBe('hello');
    expect(object.contentType).toBe('application/pdf');
    expect(await storage.exists('attachments/missing')).toBe(false);
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ['GET', 'https://storage.example.test/files/attachments/abc'],
      ['HEAD', 'https://storage.example.test/files/attachments/missing'],
    ]);
    expect(Object.keys(storage).sort()).toEqual(['exists', 'get', 'put']);
  });

  it('refuses unsafe keys', async () => {
    const storage = createS3Storage({ ...options, forcePathStyle: true }, fakeFetch);
    await expect(storage.get('../secret')).rejects.toThrow('Invalid storage key');
    await expect(storage.get('/abs')).rejects.toThrow('Invalid storage key');
    expect(calls).toHaveLength(0);
  });
});

describe('filesystem driver', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'naqsh-storage-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('stores, reads back and never overwrites', async () => {
    const storage = createFilesystemStorage(dir);
    await storage.put('attachments/one', Buffer.from('abc'), 'image/png');
    expect(await storage.exists('attachments/one')).toBe(true);
    expect(await storage.get('attachments/one')).toEqual({
      body: Buffer.from('abc'),
      contentType: 'image/png',
    });
    await expect(storage.put('attachments/one', Buffer.from('x'), 'image/png')).rejects.toThrow();
  });
});

describe('configuration', () => {
  const base = {
    NODE_ENV: 'production' as const,
    STORAGE_DIR: '.storage',
    STORAGE_REGION: 'auto',
    STORAGE_FORCE_PATH_STYLE: false,
    STORAGE_ENDPOINT: undefined,
    STORAGE_BUCKET: undefined,
    STORAGE_ACCESS_KEY_ID: undefined,
    STORAGE_SECRET_ACCESS_KEY: undefined,
  };
  it('production refuses the filesystem driver and incomplete bucket settings', () => {
    expect(() => createStorage({ ...base, STORAGE_DRIVER: 'filesystem' })).toThrow(
      'not allowed in production',
    );
    expect(() => createStorage({ ...base, STORAGE_DRIVER: 's3', STORAGE_BUCKET: 'files' })).toThrow(
      'STORAGE_ENDPOINT, STORAGE_ACCESS_KEY_ID, STORAGE_SECRET_ACCESS_KEY',
    );
  });
});

describe('ops bucket (backups)', () => {
  const xml = (keys: string[], next?: string) =>
    `<?xml version="1.0"?><ListBucketResult>${keys
      .map(
        (k) =>
          `<Contents><Key>${k}</Key><LastModified>2031-01-01T00:00:00.000Z</LastModified><Size>3</Size></Contents>`,
      )
      .join('')}<IsTruncated>${next ? 'true' : 'false'}</IsTruncated>${
      next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ''
    }</ListBucketResult>`;

  it('lists across pages with signed query strings, and deletes only under its prefix', async () => {
    const urls: string[] = [];
    const pages = [xml(['db/a.dump'], 'tok/1'), xml(['db/b.dump'])];
    const fakeFetch: typeof fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      urls.push(`${init?.method ?? 'GET'} ${url}`);
      const body =
        init?.method === 'GET' && url.includes('list-type') ? (pages.shift() ?? '') : null;
      return Promise.resolve(new Response(body, { status: init?.method === 'DELETE' ? 204 : 200 }));
    };
    const bucket = createS3Bucket(
      {
        endpoint: 'https://storage.example.test',
        region: 'auto',
        bucket: 'backups',
        accessKeyId: 'AK',
        secretAccessKey: 'SK',
        forcePathStyle: true,
      },
      'db/',
      fakeFetch,
    );
    const listed = await bucket.list('db/');
    expect(listed.map((o) => [o.key, o.size])).toEqual([
      ['db/a.dump', 3],
      ['db/b.dump', 3],
    ]);
    expect(urls[1]).toContain('continuation-token=tok%2F1');
    await bucket.delete('db/a.dump');
    await expect(bucket.delete('files/attachments/x')).rejects.toThrow('not allowed');
    expect(urls.filter((u) => u.startsWith('DELETE'))).toEqual([
      'DELETE https://storage.example.test/backups/db/a.dump',
    ]);
  });

  it('canonical query strings are sorted and RFC 3986 encoded', () => {
    expect(canonicalQuery({ prefix: 'db/', 'list-type': '2' })).toBe('list-type=2&prefix=db%2F');
  });
});
