// UI hooks the API client calls on authentication outcomes (F4). Providers register them at
// startup (`src/app/providers.tsx`) so the client stays framework-free and unit-testable.
export interface ApiHandlers {
  /** The session is missing or expired (401 UNAUTHENTICATED): send the user to sign in. */
  readonly onUnauthenticated?: () => void;
  /**
   * Step-up needed (401 REAUTH_REQUIRED, §14.3): open the re-authentication dialog. Resolves to
   * true once the user re-authenticated, false if they cancelled.
   */
  readonly requestReauth?: () => Promise<boolean>;
}

let handlers: ApiHandlers = {};

export const getApiHandlers = (): ApiHandlers => handlers;

/** Merges the given handlers; returns a function that removes exactly those again. */
export function registerApiHandlers(next: ApiHandlers): () => void {
  handlers = { ...handlers, ...next };
  return () => {
    const remaining: { -readonly [K in keyof ApiHandlers]: ApiHandlers[K] } = { ...handlers };
    if (
      next.onUnauthenticated !== undefined &&
      remaining.onUnauthenticated === next.onUnauthenticated
    ) {
      delete remaining.onUnauthenticated;
    }
    if (next.requestReauth !== undefined && remaining.requestReauth === next.requestReauth) {
      delete remaining.requestReauth;
    }
    handlers = remaining;
  };
}
