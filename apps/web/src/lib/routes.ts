// Route constants shared by the shell and the API client wiring (F4).

/** Sign-in page. Owned and built by F3; the guard only redirects there. */
export const LOGIN_PATH = '/login';

/** Component gallery for visual RTL review (T-10). Never served in Production. */
export const UI_GALLERY_PATH = '/dev/ui-gallery';

/** Builds the login URL that returns the user to where they were. */
export function loginUrl(returnTo: string): string {
  const safe = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';
  return `${LOGIN_PATH}?next=${encodeURIComponent(safe)}`;
}
