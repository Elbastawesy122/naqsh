// Content Security Policy (F4; spec §14.1 XSS row, §14.5 Headers row).
//
// Nonce-based: `src/proxy.ts` creates a fresh nonce per page request and sends this policy on
// both the request (Next.js reads the nonce from it and stamps its own scripts) and the
// response. Pages are therefore rendered dynamically (see the root layout).
//
// - script-src: 'self' + nonce + 'strict-dynamic'; never 'unsafe-inline'. `'unsafe-eval'` is
//   added only in `next dev` (React needs it there for debugging stacks).
// - style-src keeps 'unsafe-inline': Radix positions popovers with inline style attributes,
//   which nonces cannot cover. Script execution is what the policy protects.
// - Everything else is same-origin only: the API is reached through the same-origin rewrite,
//   and fonts are self-hosted by next/font at build time. Exception (§14.4, T-05): connect-src
//   also allows the API origin for direct uploads when NAQSH_API_ORIGIN is configured.

import 'server-only';

export interface CspOptions {
  readonly nonce: string;
  readonly dev: boolean;
  /** Add upgrade-insecure-requests (only meaningful when served over https). */
  readonly upgradeInsecureRequests: boolean;
  /** §14.4 direct upload origin (the API's https origin); the only other origin the page may call. */
  readonly uploadOrigin?: string | undefined;
}

/** Accepts only a bare https origin, so a misconfigured value can't widen the policy. */
export function safeUploadOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && url.origin === value.trim() ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function buildContentSecurityPolicy({
  nonce,
  dev,
  upgradeInsecureRequests,
  uploadOrigin,
}: CspOptions): string {
  const directives: [string, ...string[]][] = [
    ['default-src', "'self'"],
    [
      'script-src',
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(dev ? ["'unsafe-eval'"] : []),
    ],
    ['style-src', "'self'", "'unsafe-inline'"],
    ['img-src', "'self'", 'data:', 'blob:'],
    ['font-src', "'self'"],
    ['connect-src', "'self'", ...(uploadOrigin ? [uploadOrigin] : [])],
    ['object-src', "'none'"],
    ['base-uri', "'self'"],
    ['form-action', "'self'"],
    ['frame-ancestors', "'none'"],
    ['frame-src', "'none'"],
    ['manifest-src', "'self'"],
    ['worker-src', "'self'"],
  ];
  if (upgradeInsecureRequests) directives.push(['upgrade-insecure-requests']);
  return directives.map((parts) => parts.join(' ')).join('; ');
}

/** 128-bit random nonce, base64-encoded. */
export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
