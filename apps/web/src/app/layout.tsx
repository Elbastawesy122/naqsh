// Root layout (F4): Arabic, right-to-left, self-hosted Arabic font, shared providers.
import type { Metadata, Viewport } from 'next';
import { IBM_Plex_Sans_Arabic } from 'next/font/google';
import type { ReactNode } from 'react';

import { DemoBanner } from '@/components/shell/demo-banner';

import { Providers } from './providers';

import './globals.css';

// Downloaded at build time and served from this origin (no request to Google at runtime), so the
// CSP keeps `font-src 'self'`. IBM Plex Sans Arabic covers Arabic and Latin with matching metrics,
// which keeps mixed text (request numbers, amounts, emails) even.
const arabicFont = IBM_Plex_Sans_Arabic({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-arabic',
  display: 'swap',
});

export const metadata: Metadata = {
  title: { default: 'نقش', template: '%s · نقش' },
  description: 'نظام إدارة المشتريات',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

// Every page is rendered per request: the CSP nonce from src/proxy.ts must reach Next's scripts.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className={arabicFont.variable}>
      <body>
        <DemoBanner />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
