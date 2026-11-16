// CSRF token handling (F4; spec §14.4: SameSite=Lax + a session-bound token in a custom header on
// every state-changing request + Origin check on the server).
//
// The token comes from `GET /api/auth/me` (`MeResponse.csrfToken`, F1 contract; issued by F3).
// It is kept in memory only: never in localStorage or a readable cookie.
//
// Header name: F1 did not fix one, so the web client defines it here. F2/F3 must read the same
// header (documented in apps/web/README.md).
export const CSRF_HEADER = 'X-CSRF-Token';

let token: string | undefined;

export const getCsrfToken = (): string | undefined => token;

export function setCsrfToken(next: string | undefined): void {
  token = next;
}

export function clearCsrfToken(): void {
  token = undefined;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const isStateChanging = (method: string): boolean => !SAFE_METHODS.has(method.toUpperCase());
