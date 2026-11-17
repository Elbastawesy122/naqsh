// Next.js proxy (formerly "middleware"; F4). Runs on the server only, never in the browser.
//
// 1. `/api/*`: same-origin external rewrite to the Railway API with the secret header (§14.4),
//    allowed only where `resolveApiProxy` says so (Production, or local development). Otherwise
//    it answers 503 in the uniform error format, so a Preview deployment never reaches the API.
// 2. Pages: a per-request CSP nonce (§14.5).
import type { ErrorResponse } from '@naqsh/contracts';
import { NextResponse, type NextRequest } from 'next/server';

import {
  PROXY_STATUS_HEADER,
  buildUpstreamUrl,
  resolveApiProxy,
  upstreamHeaders,
  type ProxyBlockReason,
} from '@/lib/server/api-proxy';
import { buildContentSecurityPolicy, createNonce, safeUploadOrigin } from '@/lib/server/csp';

function blocked(reason: ProxyBlockReason | 'invalid_path'): NextResponse {
  const correlationId = crypto.randomUUID();
  // Diagnostic only: the reason and correlation id, never configuration values.
  console.warn(`[naqsh-proxy] /api request not forwarded: ${reason} (${correlationId})`);
  const body: ErrorResponse = {
    error: {
      code: reason === 'invalid_path' ? 'NOT_FOUND' : 'UNAVAILABLE',
      message: 'The API is not available from this deployment.',
      correlationId,
    },
  };
  return NextResponse.json(body, {
    status: reason === 'invalid_path' ? 404 : 503,
    headers: { [PROXY_STATUS_HEADER]: 'disabled', 'cache-control': 'no-store' },
  });
}

function proxyApi(request: NextRequest): NextResponse {
  const decision = resolveApiProxy(process.env);
  if (decision.kind === 'blocked') return blocked(decision.reason);

  const { pathname, search } = request.nextUrl;
  const target = buildUpstreamUrl(decision.origin, pathname, search);
  if (target === undefined) return blocked('invalid_path');

  // The request-header override replaces the whole header set: Next.js deletes every incoming
  // header that is not in the returned set before proxying (and `next start` then sets Host from
  // the rewrite target). See upstreamHeaders for the allowlist.
  return NextResponse.rewrite(target, {
    request: {
      headers: upstreamHeaders(request.headers, { mode: decision.mode, secret: decision.secret }),
    },
  });
}

function withCsp(request: NextRequest): NextResponse {
  const nonce = createNonce();
  const policy = buildContentSecurityPolicy({
    nonce,
    dev: process.env.NODE_ENV === 'development',
    upgradeInsecureRequests: request.nextUrl.protocol === 'https:',
    uploadOrigin: safeUploadOrigin(process.env['NAQSH_API_ORIGIN']),
  });

  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('content-security-policy', policy);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  if (pathname === '/api' || pathname.startsWith('/api/')) return proxyApi(request);
  return withCsp(request);
}

export const config = {
  matcher: [
    '/api/:path*',
    // Pages only: skip build assets, images and route prefetches.
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
