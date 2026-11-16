import { CSRF_HEADER } from '@/lib/api/csrf';

import {
  FORWARDED_REQUEST_HEADERS,
  MIN_SECRET_LENGTH,
  ORIGIN_SECRET_HEADER,
  buildUpstreamUrl,
  parseApiOrigin,
  parseClientIp,
  resolveApiProxy,
  upstreamHeaders,
} from '../api-proxy';

const SECRET = 's'.repeat(MIN_SECRET_LENGTH);
const ORIGIN = 'https://naqsh-api.up.railway.app';

describe('resolveApiProxy (spec §14.4, §18.2 ND-32)', () => {
  it('forwards in Vercel Production with an https origin and a long secret', () => {
    expect(
      resolveApiProxy({
        VERCEL: '1',
        VERCEL_ENV: 'production',
        NAQSH_API_ORIGIN: ORIGIN,
        NAQSH_ORIGIN_SECRET: SECRET,
      }),
    ).toEqual({ kind: 'forward', mode: 'production', origin: ORIGIN, secret: SECRET });
  });

  it.each(['preview', 'development', ''])(
    'never forwards from a Vercel "%s" deployment, even if the variables leaked into it',
    (vercelEnv) => {
      expect(
        resolveApiProxy({
          VERCEL: '1',
          VERCEL_ENV: vercelEnv,
          NAQSH_API_ORIGIN: ORIGIN,
          NAQSH_ORIGIN_SECRET: SECRET,
        }),
      ).toEqual({ kind: 'blocked', reason: 'non_production_deployment' });
    },
  );

  it('treats VERCEL_URL alone as "on Vercel" (fails closed without VERCEL_ENV)', () => {
    expect(
      resolveApiProxy({
        VERCEL_URL: 'naqsh-git-x.vercel.app',
        NAQSH_API_ORIGIN: ORIGIN,
        NAQSH_ORIGIN_SECRET: SECRET,
      }),
    ).toEqual({ kind: 'blocked', reason: 'non_production_deployment' });
  });

  it('Production fails closed without the origin or the secret', () => {
    expect(resolveApiProxy({ VERCEL_ENV: 'production', NAQSH_ORIGIN_SECRET: SECRET })).toEqual({
      kind: 'blocked',
      reason: 'not_configured',
    });
    expect(resolveApiProxy({ VERCEL_ENV: 'production', NAQSH_API_ORIGIN: ORIGIN })).toEqual({
      kind: 'blocked',
      reason: 'not_configured',
    });
    expect(
      resolveApiProxy({
        VERCEL_ENV: 'production',
        NAQSH_API_ORIGIN: ' ',
        NAQSH_ORIGIN_SECRET: SECRET,
      }),
    ).toEqual({
      kind: 'blocked',
      reason: 'not_configured',
    });
  });

  it.each([
    ['plain http to a public host', 'http://naqsh-api.up.railway.app'],
    ['a path', `${ORIGIN}/api`],
    ['credentials', 'https://user:pass@naqsh-api.up.railway.app'],
    ['a query', `${ORIGIN}?x=1`],
    ['garbage', 'not a url'],
  ])('Production rejects an origin with %s', (_label, origin) => {
    expect(
      resolveApiProxy({
        VERCEL_ENV: 'production',
        NAQSH_API_ORIGIN: origin,
        NAQSH_ORIGIN_SECRET: SECRET,
      }),
    ).toEqual({ kind: 'blocked', reason: 'invalid_config' });
  });

  it('Production rejects a short secret', () => {
    expect(
      resolveApiProxy({
        VERCEL_ENV: 'production',
        NAQSH_API_ORIGIN: ORIGIN,
        NAQSH_ORIGIN_SECRET: SECRET.slice(1),
      }),
    ).toEqual({ kind: 'blocked', reason: 'invalid_config' });
  });

  it('accepts loopback http in production mode (local production-mode tests only)', () => {
    expect(
      resolveApiProxy({
        VERCEL_ENV: 'production',
        NAQSH_API_ORIGIN: 'http://127.0.0.1:4510',
        NAQSH_ORIGIN_SECRET: SECRET,
      }),
    ).toMatchObject({ kind: 'forward', origin: 'http://127.0.0.1:4510' });
  });

  it('local development forwards to a loopback origin; the secret is optional', () => {
    expect(resolveApiProxy({ NAQSH_API_ORIGIN: 'http://localhost:4000/' })).toEqual({
      kind: 'forward',
      mode: 'local',
      origin: 'http://localhost:4000',
      secret: undefined,
    });
  });

  it.each([ORIGIN, 'http://naqsh-api.up.railway.app', 'https://10.0.0.5:4000'])(
    'local mode never forwards to a non-loopback origin (%s), so a misdetected deployment cannot reach Railway',
    (origin) => {
      expect(resolveApiProxy({ NAQSH_API_ORIGIN: origin, NAQSH_ORIGIN_SECRET: SECRET })).toEqual({
        kind: 'blocked',
        reason: 'invalid_config',
      });
    },
  );

  it('local development without NAQSH_API_ORIGIN does not forward', () => {
    expect(resolveApiProxy({})).toEqual({ kind: 'blocked', reason: 'not_configured' });
  });
});

describe('parseApiOrigin', () => {
  it('normalises the origin', () => {
    expect(parseApiOrigin('https://Example.COM/', { requireHttps: true })).toBe(
      'https://example.com',
    );
  });
});

describe('buildUpstreamUrl', () => {
  it('keeps the /api path and the query string', () => {
    expect(buildUpstreamUrl(ORIGIN, '/api/requests', '?page=2')?.toString()).toBe(
      `${ORIGIN}/api/requests?page=2`,
    );
    expect(buildUpstreamUrl(ORIGIN, '/api', '')?.toString()).toBe(`${ORIGIN}/api`);
  });

  it.each(['/apix', '/', '/_next/static/x.js', '//evil.example/api/x'])('refuses "%s"', (path) => {
    expect(buildUpstreamUrl(ORIGIN, path, '')).toBeUndefined();
  });
});

describe('upstreamHeaders: explicit allowlist (review finding M1)', () => {
  const browserRequest = () =>
    new Headers({
      accept: 'application/json',
      'content-type': 'application/json',
      'content-length': '17',
      cookie: 'naqsh_session=abc',
      'x-csrf-token': 'csrf-token-0123456789',
      origin: 'https://naqsh.vercel.app',
      'sec-fetch-site': 'same-origin',
      'user-agent': 'Mozilla/5.0',
      // Everything below is client-controlled or infrastructure and must not pass as-is.
      host: 'attacker.example',
      'x-forwarded-for': '6.6.6.6',
      'x-forwarded-host': 'attacker.example',
      'x-forwarded-proto': 'http',
      'x-real-ip': '203.0.113.7',
      forwarded: 'for=6.6.6.6;host=attacker.example',
      'x-correlation-id': 'chosen-by-client',
      [ORIGIN_SECRET_HEADER]: 'spoofed',
      authorization: 'Bearer something',
      'x-custom': 'anything',
    });

  it('keeps exactly the allowlisted application headers', () => {
    const headers = upstreamHeaders(browserRequest(), { mode: 'local', secret: undefined });
    expect(Object.fromEntries(headers)).toEqual({
      accept: 'application/json',
      'content-type': 'application/json',
      'content-length': '17',
      cookie: 'naqsh_session=abc',
      'x-csrf-token': 'csrf-token-0123456789',
      origin: 'https://naqsh.vercel.app',
      'sec-fetch-site': 'same-origin',
      'user-agent': 'Mozilla/5.0',
    });
  });

  it('the CSRF header the API client sends is on the allowlist', () => {
    expect(FORWARDED_REQUEST_HEADERS).toContain(CSRF_HEADER.toLowerCase());
  });

  it.each([
    'host',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
    'forwarded',
    'x-correlation-id',
    'authorization',
  ])('never forwards the client-supplied "%s" header', (name) => {
    for (const mode of ['production', 'local'] as const) {
      expect(upstreamHeaders(browserRequest(), { mode, secret: SECRET }).has(name)).toBe(false);
    }
  });

  it('never forwards a client-supplied X-Forwarded-For; Production sends only the platform address', () => {
    const production = upstreamHeaders(browserRequest(), { mode: 'production', secret: SECRET });
    expect(production.get('x-forwarded-for')).toBe('203.0.113.7'); // from x-real-ip, single value
    const local = upstreamHeaders(browserRequest(), { mode: 'local', secret: undefined });
    expect(local.has('x-forwarded-for')).toBe(false);
  });

  it.each([undefined, '', '1.2.3.4, 5.6.7.8', 'not-an-ip', 'a'.repeat(60)])(
    'sends no client address when the platform header is %p',
    (realIp) => {
      const incoming = new Headers({ 'x-forwarded-for': '6.6.6.6' });
      if (realIp !== undefined) incoming.set('x-real-ip', realIp);
      const headers = upstreamHeaders(incoming, { mode: 'production', secret: SECRET });
      expect(headers.has('x-forwarded-for')).toBe(false);
    },
  );

  it('replaces any client-supplied secret with the configured one', () => {
    const headers = upstreamHeaders(browserRequest(), { mode: 'production', secret: SECRET });
    expect(headers.get(ORIGIN_SECRET_HEADER)).toBe(SECRET);
  });

  it('drops a client-supplied secret when none is configured', () => {
    const headers = upstreamHeaders(browserRequest(), { mode: 'local', secret: undefined });
    expect(headers.has(ORIGIN_SECRET_HEADER)).toBe(false);
  });
});

describe('parseClientIp', () => {
  it.each(['203.0.113.7', '2001:db8::1', '::1'])('accepts %s', (ip) => {
    expect(parseClientIp(ip)).toBe(ip);
  });

  it.each([null, '', 'host.example', '1.2.3.4, 5.6.7.8', '1.2.3.4:80x', '<script>'])(
    'rejects %p',
    (raw) => {
      expect(parseClientIp(raw)).toBeUndefined();
    },
  );
});
