import type { Metadata } from 'next';
import { Suspense } from 'react';

import { LoginFlow } from '@/features/auth/login-flow';

export const metadata: Metadata = { title: 'تسجيل الدخول — نقش' };

export default function LoginPage() {
  // useSearchParams (the `next` return path) needs a Suspense boundary for static rendering.
  return (
    <Suspense>
      <LoginFlow />
    </Suspense>
  );
}
