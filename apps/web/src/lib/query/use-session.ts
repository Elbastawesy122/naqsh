'use client';

import { useQuery } from '@tanstack/react-query';

import { fetchSession, isApiError } from '@/lib/api';

import { sessionQueryKey } from './keys';

/**
 * Current user via `/api/auth/me` (F3 implements the endpoint). The UI guard uses it for the
 * experience only; the server enforces every permission (§17 "route protection").
 */
export function useSession() {
  return useQuery({
    queryKey: sessionQueryKey,
    queryFn: fetchSession,
    staleTime: 60_000,
    // A missing session is not transient: retry once for network/5xx only.
    retry: (failureCount, error) => failureCount < 1 && isApiError(error) && error.retryable,
  });
}
