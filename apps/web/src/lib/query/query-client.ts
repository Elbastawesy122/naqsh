// TanStack Query defaults (F4; spec §17 "fetching from the browser through TanStack Query").
import { QueryClient } from '@tanstack/react-query';

import { isApiError } from '@/lib/api';

const MAX_RETRIES = 2;

/** Retry reads only for transient failures (network, 5xx); never for 4xx answers. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_RETRIES) return false;
  return isApiError(error) ? error.retryable : true;
}

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: shouldRetry,
        refetchOnWindowFocus: true,
      },
      mutations: {
        // Mutations are never retried automatically (they may not be idempotent).
        retry: false,
      },
    },
  });
}
