// Same-origin API proxy policy (F4; spec §14.4 D-50/ND-20/ND-37, §18.2 ND-32/T-13).
//
// The browser only ever talks to the Vercel origin. `/api/*` is rewritten server-side to the
// Railway API, and the secret `X-Origin-Secret` header is added on the way out so the API can
// reject anything that did not come through Vercel. This module decides whether that rewrite is
// allowed in the current environment and which request headers go upstream. It is pure (it reads
// the env object and headers it is given), so the whole policy is unit-tested; `src/proxy.ts`
// applies it.
//
// Forwarding rules:
//  * On Vercel (any VERCEL_* system variable present), only `VERCEL_ENV=production` may forward.
//    Preview and development deployments never reach the API, even if the variables leak into
//    them. The primary control is still that NAQSH_API_ORIGIN / NAQSH_ORIGIN_SECRET are defined
//    for the Production environment only (§18.2).
//  * Production fails closed: both variables are required, the origin must be https (loopback
//    http is accepted only for local production-mode tests), and the secret must be long.
//  * Off Vercel (local development and the Playwright stub), NAQSH_API_ORIGIN enables the proxy,
//    the secret is optional, and the origin must be a loopback address. So if a Vercel deployment
//    were ever misdetected as local (no VERCEL_* variables), it still could not reach Railway.
//  * Never NEXT_PUBLIC_*: neither value is ever sent to the browser.
//
// Header rules (see `upstreamHeaders`): an explicit allowlist. Everything else the client sends
// (Host, X-Forwarded-*, X-Real-IP, Forwarded, X-Correlation-Id, X-Origin-Secret, ...) is dropped.
import 'server-only';

export const ORIGIN_SECRET_HEADER = 'x-origin-secret';
/** Response marker set when the proxy refuses to forward (diagnostics, never secret). */
export const PROXY_STATUS_HEADER = 'x-naqsh-api-proxy';
export const MIN_SECRET_LENGTH = 32;

export type ProxyEnv = Readonly<Record<string, string | undefined>>;

export type ProxyBlockReason = 'non_production_deployment' | 'not_configured' | 'invalid_config';
export type ProxyMode = 'production' | 'local';

export type ProxyDecision =
  | {
      readonly kind: 'forward';
      readonly mode: ProxyMode;
      readonly origin: string;
      readonly secret: string | undefined;
    }
  | { readonly kind: 'blocked'; readonly reason: ProxyBlockReason };

const value = (env: ProxyEnv, key: string): string | undefined => {
  const raw = env[key]?.trim();
  return raw === undefined || raw === '' ? undefined : raw;
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Returns the normalised origin (scheme://host[:port]) or undefined when not acceptable. */
export function parseApiOrigin(
  raw: string,
  { requireHttps, requireLoopback = false }: { requireHttps: boolean; requireLoopback?: boolean },
): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  const schemeOk =
    url.protocol === 'https:' || (url.protocol === 'http:' && (!requireHttps || loopback));
  const originOnly =
    url.username === '' &&
    url.password === '' &&
    (url.pathname === '/' || url.pathname === '') &&
    url.search === '' &&
    url.hash === '';
  return schemeOk && originOnly && (loopback || !requireLoopback) ? url.origin : undefined;
}

export function resolveApiProxy(env: ProxyEnv): ProxyDecision {
  const onVercel =
    value(env, 'VERCEL') !== undefined ||
    value(env, 'VERCEL_ENV') !== undefined ||
    value(env, 'VERCEL_URL') !== undefined;
  const rawOrigin = value(env, 'NAQSH_API_ORIGIN');
  const secret = value(env, 'NAQSH_ORIGIN_SECRET');

  if (onVercel) {
    if (value(env, 'VERCEL_ENV') !== 'production') {
      return { kind: 'blocked', reason: 'non_production_deployment' };
    }
    if (rawOrigin === undefined || secret === undefined) {
      return { kind: 'blocked', reason: 'not_configured' };
    }
    const origin = parseApiOrigin(rawOrigin, { requireHttps: true });
    if (origin === undefined || secret.length < MIN_SECRET_LENGTH) {
      return { kind: 'blocked', reason: 'invalid_config' };
    }
    return { kind: 'forward', mode: 'production', origin, secret };
  }

  if (rawOrigin === undefined) return { kind: 'blocked', reason: 'not_configured' };
  const origin = parseApiOrigin(rawOrigin, { requireHttps: false, requireLoopback: true });
  if (origin === undefined) return { kind: 'blocked', reason: 'invalid_config' };
  return { kind: 'forward', mode: 'local', origin, secret };
}

/**
 * Builds the upstream URL for an incoming `/api/...` path. The path keeps its `/api` prefix (the
 * API serves `/api/health` etc.). Returns undefined for anything outside `/api` or any result that
 * would leave the configured origin.
 */
export function buildUpstreamUrl(
  origin: string,
  pathname: string,
  search: string,
): URL | undefined {
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return undefined;
  let url: URL;
  try {
    url = new URL(`${origin}${pathname}${search}`);
  } catch {
    return undefined;
  }
  return url.origin === origin ? url : undefined;
}

/**
 * Request headers the API needs, copied from the browser request when present. Anything not listed
 * here never reaches the API. In particular:
 *  - Host: dropped; the upstream Host comes from the configured origin (the rewrite target).
 *  - X-Forwarded-For / X-Real-IP / Forwarded / X-Forwarded-Host / -Proto: dropped. The only
 *    client address sent upstream is the one built below from the platform header.
 *  - X-Correlation-Id: dropped; the API assigns its own correlation id.
 *  - X-Origin-Secret: dropped; only the configured value is sent.
 *  - Authorization: not used (sessions are cookies, §14.2); the upload-token fallback of §14.4
 *    goes to Railway directly, not through this proxy.
 */
export const FORWARDED_REQUEST_HEADERS: readonly string[] = [
  'accept',
  'accept-encoding',
  'accept-language',
  'content-length',
  'content-type',
  'cookie', // HttpOnly first-party session cookie (§14.4)
  'if-match',
  'if-none-match',
  'origin', // CSRF Origin check in the API (§14.4, F3)
  'sec-fetch-site', // CSRF defence in depth (F3)
  'user-agent',
  'x-csrf-token', // session-bound CSRF token (src/lib/api/csrf.ts)
];

/**
 * Header that Vercel sets to the connecting client's address, replacing any value the client sent.
 * Read only in Production mode, i.e. on Vercel. Whether Vercel really overwrites it for requests
 * proxied this way is a Deployment-phase check (apps/web/README.md).
 */
export const PLATFORM_CLIENT_IP_HEADER = 'x-real-ip';
/** Header the API reads the client address from once the origin secret is valid (ND-37, F2). */
export const UPSTREAM_CLIENT_IP_HEADER = 'x-forwarded-for';

const IP_ADDRESS = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]*:[0-9a-f:.]*)$/i;

/** One IPv4 or IPv6 address, else undefined (no lists, ports or other text). */
export function parseClientIp(raw: string | null): string | undefined {
  const candidate = raw?.trim();
  return candidate !== undefined && candidate.length <= 45 && IP_ADDRESS.test(candidate)
    ? candidate
    : undefined;
}

export interface UpstreamHeaderOptions {
  readonly mode: ProxyMode;
  readonly secret: string | undefined;
}

/**
 * The complete header set for the upstream request: the allowlisted client headers, the client
 * address (Production only, from the platform header), and the configured origin secret.
 */
export function upstreamHeaders(
  incoming: Headers,
  { mode, secret }: UpstreamHeaderOptions,
): Headers {
  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const headerValue = incoming.get(name);
    if (headerValue !== null) headers.set(name, headerValue);
  }
  if (mode === 'production') {
    const clientIp = parseClientIp(incoming.get(PLATFORM_CLIENT_IP_HEADER));
    if (clientIp !== undefined) headers.set(UPSTREAM_CLIENT_IP_HEADER, clientIp);
  }
  if (secret !== undefined) headers.set(ORIGIN_SECRET_HEADER, secret);
  return headers;
}
