'use client';

// App-wide client providers (F4): RTL direction for Radix, TanStack Query, the re-auth dialog,
// and the login redirect for expired sessions.
import { QueryClientProvider } from '@tanstack/react-query';
import { Direction } from 'radix-ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

import { ReauthProvider } from '@/components/ui/reauth-dialog';
import { registerApiHandlers } from '@/lib/api';
import '@/lib/forms/zod-locale';
import { makeQueryClient } from '@/lib/query/query-client';
import { isPublicPath, loginUrl } from '@/lib/routes';

function UnauthenticatedRedirect() {
  const router = useRouter();
  useEffect(() => {
    let redirecting = false;
    return registerApiHandlers({
      onUnauthenticated: () => {
        const { pathname, search } = window.location;
        if (redirecting || isPublicPath(pathname)) return;
        redirecting = true;
        router.replace(loginUrl(`${pathname}${search}`));
      },
    });
  }, [router]);
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(makeQueryClient);
  return (
    <Direction.Provider dir="rtl">
      <QueryClientProvider client={queryClient}>
        <ReauthProvider>
          <UnauthenticatedRedirect />
          {children}
        </ReauthProvider>
      </QueryClientProvider>
    </Direction.Provider>
  );
}
