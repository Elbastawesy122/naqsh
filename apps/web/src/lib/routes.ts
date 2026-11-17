// Route constants shared by the shell and the API client wiring (F4, F3).

/** Sign-in page (F3). The guard redirects there. */
export const LOGIN_PATH = '/login';
export const INVITE_PATH = '/invite';
export const FORGOT_PASSWORD_PATH = '/forgot-password';
export const RESET_PASSWORD_PATH = '/reset-password';
/** Demo self-registration (server switch DEMO_OPEN_SIGNUP; the page says so when closed). */
export const SIGNUP_PATH = '/signup';

/** Pages that work without a session: the "session expired" redirect must not fire on them. */
export const PUBLIC_PATHS: readonly string[] = [
  LOGIN_PATH,
  INVITE_PATH,
  FORGOT_PASSWORD_PATH,
  RESET_PASSWORD_PATH,
  SIGNUP_PATH,
];

export const isPublicPath = (pathname: string): boolean =>
  PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));

/** Component gallery for visual RTL review (T-10). Never served in Production. */
export const UI_GALLERY_PATH = '/dev/ui-gallery';

/** A same-origin path to return to after sign-in, or "/" for anything else. */
export function safeReturnPath(raw: string | null | undefined): string {
  // "//host" and "/\host" are protocol-relative in browsers: never follow them.
  const safe =
    typeof raw === 'string' &&
    raw.startsWith('/') &&
    !raw.startsWith('//') &&
    !raw.startsWith('/\\');
  return safe ? raw : '/';
}

/** Builds the login URL that returns the user to where they were. */
export function loginUrl(returnTo: string): string {
  return `${LOGIN_PATH}?next=${encodeURIComponent(safeReturnPath(returnTo))}`;
}
