// Next.js configuration (F4).
//
// The `/api/*` rewrite to Railway is NOT configured here: it lives in `src/proxy.ts`, which is
// the only place that can add the secret header to the upstream request without exposing it,
// and which refuses to forward from Preview deployments (§14.4, §18.2). The per-request CSP is
// also set there; the static security headers below apply to every response.
import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // @naqsh/contracts is shipped as TypeScript source inside the workspace (F1).
  transpilePackages: ['@naqsh/contracts'],
  // F1 contracts use NodeNext-style specifiers (`./enums.js` pointing at `enums.ts`). Turbopack
  // has no extension alias, so the app builds with webpack (`--webpack` in package.json) and
  // maps `.js` imports to their TypeScript sources first, falling back to real `.js` files.
  webpack(config: { resolve: { extensionAlias?: Record<string, string[]> } }) {
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js'],
    };
    return config;
  },
  headers() {
    return Promise.resolve([{ source: '/:path*', headers: securityHeaders }]);
  },
};

export default nextConfig;
