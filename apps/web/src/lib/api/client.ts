// Browser API client (F4; spec §14.4, §17). The only way the UI talks to the backend.
//
// - Same origin only: every path must start with `/api/`; the Vercel proxy forwards it (§14.4).
// - Cookies: the session cookie is HttpOnly and first-party; `credentials: 'same-origin'` sends it.
// - CSRF: state-changing requests carry the session-bound token in `X-CSRF-Token`. A missing token
//   is fetched from `/api/auth/me` first; one `CSRF_INVALID` answer refreshes it and retries once.
// - Errors: every failure is an `ApiError` (see errors.ts).
// - `REAUTH_REQUIRED`: asks the registered re-auth dialog, then retries once if the user confirmed.
// - `UNAUTHENTICATED`: clears the token and notifies the registered handler (login redirect).
import { MeResponse } from '@naqsh/contracts';
import type { z } from 'zod';

import { CSRF_HEADER, clearCsrfToken, getCsrfToken, isStateChanging, setCsrfToken } from './csrf';
import { ApiError, errorFromResponse, isApiError } from './errors';
import { getApiHandlers } from './handlers';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type QueryParams = Readonly<Record<string, string | number | boolean | null | undefined>>;

export interface ApiRequestOptions<T> {
  readonly method?: HttpMethod;
  /** JSON-serialisable value, or FormData for multipart uploads. */
  readonly body?: unknown;
  readonly query?: QueryParams;
  /** Validates the success body (F1 contract). A mismatch is an INVALID_RESPONSE error. */
  readonly schema?: z.ZodType<T>;
  readonly signal?: AbortSignal;
  /** Set to false for the re-auth call itself, so it cannot reopen its own dialog. */
  readonly allowReauth?: boolean;
}

export const SESSION_PATH = '/api/auth/me';
export type Session = z.output<typeof MeResponse>;

const API_PATH = /^\/api(\/[^/]|\/?$)/;

function assertApiPath(path: string): void {
  if (!API_PATH.test(path) || path.includes('//') || /(^|\/)\.\.?(\/|$)/.test(path)) {
    throw new TypeError(`apiRequest only accepts same-origin /api/ paths, got "${path}"`);
  }
}

function buildUrl(path: string, query: QueryParams | undefined): string {
  if (query === undefined) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.append(key, String(value));
  }
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
}

const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError';

async function send(
  method: HttpMethod,
  url: string,
  body: unknown,
  csrfToken: string | undefined,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const headers = new Headers({ Accept: 'application/json' });
  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    payload = JSON.stringify(body);
  }
  if (csrfToken !== undefined) headers.set(CSRF_HEADER, csrfToken);

  try {
    return await fetch(url, {
      method,
      headers,
      body: payload ?? null,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: signal ?? null,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError({ code: 'NETWORK_ERROR', status: 0, debugMessage: String(error) });
  }
}

async function readBody<T>(response: Response, schema: z.ZodType<T> | undefined): Promise<T> {
  const invalid = (debugMessage: string) =>
    new ApiError({
      code: 'INVALID_RESPONSE',
      status: response.status,
      correlationId: response.headers.get('x-correlation-id') ?? undefined,
      debugMessage,
    });

  const text = response.status === 204 ? '' : await response.text();
  if (text === '') {
    if (schema === undefined) return undefined as T;
    throw invalid('Empty body where a typed response was expected');
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid('Response body is not JSON');
  }
  if (schema === undefined) return data as T;
  const parsed = schema.safeParse(data);
  if (!parsed.success)
    throw invalid(`Response does not match the contract: ${parsed.error.message}`);
  return parsed.data;
}

interface Context {
  /** Do not notify onUnauthenticated (background token refresh). */
  readonly quiet: boolean;
}

async function execute<T>(
  path: string,
  options: ApiRequestOptions<T>,
  context: Context,
): Promise<T> {
  assertApiPath(path);
  const method = options.method ?? 'GET';
  const url = buildUrl(path, options.query);
  const stateChanging = isStateChanging(method);
  let csrfRetried = false;
  let reauthRetried = false;

  for (;;) {
    const csrfToken = stateChanging ? (getCsrfToken() ?? (await refreshCsrfToken())) : undefined;
    const response = await send(method, url, options.body, csrfToken, options.signal);
    if (response.ok) return readBody(response, options.schema);

    const error = await errorFromResponse(response);

    if (error.code === 'CSRF_INVALID' && stateChanging && !csrfRetried) {
      csrfRetried = true;
      clearCsrfToken();
      continue;
    }

    if (error.code === 'REAUTH_REQUIRED' && options.allowReauth !== false && !reauthRetried) {
      const requestReauth = getApiHandlers().requestReauth;
      if (requestReauth !== undefined && (await requestReauth())) {
        reauthRetried = true;
        continue;
      }
    }

    if (error.code === 'UNAUTHENTICATED') {
      clearCsrfToken();
      if (!context.quiet) getApiHandlers().onUnauthenticated?.();
    }
    throw error;
  }
}

/** Calls a same-origin `/api/...` endpoint. Throws `ApiError` on any failure. */
export function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions<T> = {},
): Promise<T> {
  return execute(path, options, { quiet: false });
}

let sessionInFlight: Promise<Session> | undefined;

/** Loads the session (deduplicated) and stores its CSRF token. Never notifies handlers. */
function loadSession(): Promise<Session> {
  sessionInFlight ??= execute(
    SESSION_PATH,
    { schema: MeResponse, allowReauth: false },
    { quiet: true },
  )
    .then((session) => {
      setCsrfToken(session.csrfToken);
      return session;
    })
    .finally(() => {
      sessionInFlight = undefined;
    });
  return sessionInFlight;
}

async function refreshCsrfToken(): Promise<string | undefined> {
  try {
    return (await loadSession()).csrfToken;
  } catch {
    // No session yet (e.g. the login call itself): send without a token and let the server decide.
    return undefined;
  }
}

/** Current user and CSRF token (`GET /api/auth/me`). Used by the session query and route guard. */
export async function fetchSession(): Promise<Session> {
  try {
    return await loadSession();
  } catch (error) {
    if (isApiError(error) && error.code === 'UNAUTHENTICATED')
      getApiHandlers().onUnauthenticated?.();
    throw error;
  }
}

/**
 * Adopts a session returned by an MFA step (F3: the MFA endpoints answer with `MeResponse`): keeps
 * its CSRF token in memory so the next state-changing call doesn't need a `/api/auth/me` round trip.
 */
export function adoptSession(session: Session): void {
  setCsrfToken(session.csrfToken);
}
