// The real `proxy()` function (src/proxy.ts), not just the helpers: what it returns is what
// Next.js applies. For a rewrite with overridden request headers, Next.js deletes every incoming
// header that is not listed in `x-middleware-override-headers` and sets the listed ones from
// `x-middleware-request-<name>` (next/dist/server/lib/router-utils/resolve-routes.js).
// `upstreamOf` reproduces that step, so these tests show the headers the API would receive.
import { NextRequest } from 'next/server';

import { proxy } from '../../../proxy';
import { MIN_SECRET_LENGTH, ORIGIN_SECRET_HEADER, PROXY_STATUS_HEADER } from '../api-proxy';

const SECRET = 'p'.repeat(MIN_SECRET_LENGTH);
const RAILWAY = 'https://naqsh-api.up.railway.app';
const ENV_KEYS = ['VERCEL', 'VERCEL_ENV', 'VERCEL_URL', 'NAQSH_API_ORIGIN', 'NAQSH_ORIGIN_SECRET'];

let savedEnv: Record<string, string | undefined>;
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) Reflect.deleteProperty(process.env, key);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  for (const [key, saved] of Object.entries(savedEnv)) {
    if (saved === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = saved;
  }
  jest.restoreAllMocks();
});

const setEnv = (env: Record<string, string>) => Object.assign(process.env, env);

const spoofingRequest = (path = '/api/requests?page=2', method = 'POST') =>
  new NextRequest(`https://naqsh.vercel.app${path}`, {
    method,
    headers: {
      cookie: 'naqsh_session=abc',
      'x-csrf-token': 'csrf-token-0123456789',
      'content-type': 'application/json',
      origin: 'https://naqsh.vercel.app',
      host: 'attacker.example',
      'x-forwarded-for': '6.6.6.6',
      'x-real-ip': '203.0.113.7',
      forwarded: 'for=6.6.6.6',
      'x-correlation-id': 'chosen-by-client',
      [ORIGIN_SECRET_HEADER]: 'spoofed',
    },
    body: method === 'GET' ? null : '{"a":1}',
  });

/** The header set the upstream request carries after Next.js applies the proxy's override. */
// Incoming headers that are not listed are deleted, so the result is exactly the listed set.
function upstreamOf(response: Response): Map<string, string> {
  const listed = response.headers.get('x-middleware-override-headers');
  expect(listed).not.toBeNull();
  const names = new Set((listed ?? '').split(',').map((name) => name.trim()));
  const result = new Map<string, string>();
  for (const name of names) {
    const forwarded = response.headers.get(`x-middleware-request-${name}`);
    if (forwarded !== null) result.set(name, forwarded);
  }
  return result;
}

describe('proxy(): /api/* in Production mode', () => {
  beforeEach(() => {
    setEnv({
      VERCEL: '1',
      VERCEL_ENV: 'production',
      NAQSH_API_ORIGIN: RAILWAY,
      NAQSH_ORIGIN_SECRET: SECRET,
    });
  });

  it('rewrites to the configured origin only, keeping path and query', () => {
    const response = proxy(spoofingRequest());
    expect(response.headers.get('x-middleware-rewrite')).toBe(`${RAILWAY}/api/requests?page=2`);
  });

  it('sends the configured secret and the application headers, nothing client-chosen', () => {
    const request = spoofingRequest();
    const upstream = upstreamOf(proxy(request));
    expect(Object.fromEntries(upstream)).toEqual({
      cookie: 'naqsh_session=abc',
      'x-csrf-token': 'csrf-token-0123456789',
      'content-type': 'application/json',
      origin: 'https://naqsh.vercel.app',
      'x-forwarded-for': '203.0.113.7', // built from the platform header, not the client's XFF
      [ORIGIN_SECRET_HEADER]: SECRET,
    });
    // Host is not overridden: Next.js removes it and the proxy derives it from the rewrite target.
    expect(upstream.has('host')).toBe(false);
    expect(upstream.has('forwarded')).toBe(false);
    expect(upstream.has('x-real-ip')).toBe(false);
    expect(upstream.has('x-correlation-id')).toBe(false);
  });

  it('never puts the secret on the response sent back to the browser', () => {
    const response = proxy(spoofingRequest('/api/health', 'GET'));
    // The only place it appears is the internal request-override header that Next.js consumes and
    // strips before responding; check that nothing else carries it.
    for (const [name, headerValue] of response.headers) {
      if (name === `x-middleware-request-${ORIGIN_SECRET_HEADER}`) continue;
      expect(headerValue).not.toContain(SECRET);
    }
  });
});

describe('proxy(): /api/* outside Production', () => {
  it('Preview answers 503 without a rewrite, even with the variables present', async () => {
    setEnv({
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      NAQSH_API_ORIGIN: RAILWAY,
      NAQSH_ORIGIN_SECRET: SECRET,
    });
    const response = proxy(spoofingRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get('x-middleware-rewrite')).toBeNull();
    expect(response.headers.get(PROXY_STATUS_HEADER)).toBe('disabled');
    const text = await response.text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(RAILWAY);
  });

  it('local mode forwards to a loopback API without any client address', () => {
    setEnv({ NAQSH_API_ORIGIN: 'http://localhost:4000' });
    const request = spoofingRequest();
    const response = proxy(request);
    expect(response.headers.get('x-middleware-rewrite')).toBe(
      'http://localhost:4000/api/requests?page=2',
    );
    const upstream = upstreamOf(response);
    expect(upstream.has('x-forwarded-for')).toBe(false);
    expect(upstream.has(ORIGIN_SECRET_HEADER)).toBe(false); // no secret configured locally
    expect(upstream.get('cookie')).toBe('naqsh_session=abc');
  });
});

describe('proxy(): pages', () => {
  it('sets a fresh nonce-based CSP on every page response', () => {
    const first = proxy(new NextRequest('https://naqsh.vercel.app/'));
    const second = proxy(new NextRequest('https://naqsh.vercel.app/'));
    const nonceOf = (response: Response) =>
      /'nonce-([^']+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1];
    expect(nonceOf(first)).toBeDefined();
    expect(nonceOf(first)).not.toBe(nonceOf(second));
    expect(first.headers.get('content-security-policy')).toContain('upgrade-insecure-requests');
  });
});
