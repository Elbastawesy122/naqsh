import { z } from 'zod';

import { ApiError, CSRF_HEADER, apiRequest, fetchSession, registerApiHandlers } from '..';
import { setCsrfToken } from '../csrf';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const errorBody = (code: string, extra: Record<string, unknown> = {}) => ({
  error: { code, message: 'server text', correlationId: 'corr-1', ...extra },
});

const ME = {
  user: {
    id: '0193a3a0-0000-7000-8000-000000000001',
    email: 'user@example.test',
    fullName: 'مستخدم',
    roles: ['REQUESTER'],
  },
  csrfToken: 'csrf-token-0123456789',
  session: { expiresAt: '2026-11-15T10:00:00Z', reauthValidUntil: null },
};

interface Call {
  url: string;
  init: RequestInit;
}
let calls: Call[];
let responses: (Response | Error)[];

beforeEach(() => {
  calls = [];
  responses = [];
  setCsrfToken(undefined);
  globalThis.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, init: init ?? {} });
    const next = responses.shift();
    if (next === undefined) throw new Error('unexpected fetch');
    // Anything that is not a Response is a rejection (DOMException is not `instanceof Error` in
    // Jest's VM context).
    return next instanceof Response ? Promise.resolve(next) : Promise.reject(next);
  }) as typeof fetch;
});

const header = (call: Call | undefined, name: string) => new Headers(call?.init.headers).get(name);

describe('apiRequest: same origin, cookies, parsing', () => {
  it('calls the relative /api path with same-origin credentials and validates the body', async () => {
    responses.push(json(200, { status: 'ok' }));
    const result = await apiRequest('/api/health', {
      schema: z.object({ status: z.literal('ok') }),
    });
    expect(result).toEqual({ status: 'ok' });
    expect(calls[0]?.url).toBe('/api/health');
    expect(calls[0]?.init.credentials).toBe('same-origin');
    expect(header(calls[0], CSRF_HEADER)).toBeNull();
  });

  it('serialises query parameters, skipping null and undefined', async () => {
    responses.push(json(200, {}));
    await apiRequest('/api/requests', {
      query: { page: 2, q: 'abc', skip: undefined, none: null },
    });
    expect(calls[0]?.url).toBe('/api/requests?page=2&q=abc');
  });

  it.each(['https://evil.example/api/x', '//evil.example/api/x', '/other', '/api/../x', 'api/x'])(
    'refuses non-/api paths: %s',
    async (path) => {
      await expect(apiRequest(path)).rejects.toThrow(TypeError);
      expect(calls).toHaveLength(0);
    },
  );

  it('maps a contract mismatch to INVALID_RESPONSE', async () => {
    responses.push(json(200, { status: 'nope' }));
    await expect(
      apiRequest('/api/health', { schema: z.object({ status: z.literal('ok') }) }),
    ).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('returns undefined for 204', async () => {
    setCsrfToken('csrf-token-0123456789'); // state-changing: skip the /api/auth/me round trip
    responses.push(new Response(null, { status: 204 }));
    await expect(apiRequest('/api/x', { method: 'DELETE' })).resolves.toBeUndefined();
  });
});

describe('apiRequest: error conversion (F1 ErrorResponse)', () => {
  it('builds ApiError from the uniform body, with field details and a generic Arabic message', async () => {
    responses.push(
      json(
        400,
        errorBody('VALIDATION_FAILED', { details: [{ path: 'items.0.quantity', message: 'bad' }] }),
      ),
    );
    const error = await apiRequest('/api/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: 'VALIDATION_FAILED',
      status: 400,
      correlationId: 'corr-1',
      details: [{ path: 'items.0.quantity', message: 'bad' }],
    });
    expect((error as ApiError).userMessage).toBe('تحقق من البيانات المدخلة.');
    expect((error as ApiError).userMessage).not.toContain('server text');
  });

  it.each([
    [502, 'UNAVAILABLE', true],
    [503, 'UNAVAILABLE', true],
    [404, 'NOT_FOUND', false],
    [500, 'INTERNAL', true],
  ])(
    'derives the code from HTTP %i when the body is not the uniform format',
    async (status, code, retryable) => {
      responses.push(
        new Response('<html>gateway</html>', { status, headers: { 'x-correlation-id': 'edge-9' } }),
      );
      const error = (await apiRequest('/api/x').catch((e: unknown) => e)) as ApiError;
      expect(error).toMatchObject({ code, status, correlationId: 'edge-9' });
      expect(error.retryable).toBe(retryable);
    },
  );

  it('maps a network failure to NETWORK_ERROR', async () => {
    responses.push(new TypeError('Failed to fetch'));
    await expect(apiRequest('/api/x')).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 });
  });

  it('lets aborts through unchanged', async () => {
    responses.push(new DOMException('aborted', 'AbortError'));
    await expect(apiRequest('/api/x')).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('apiRequest: CSRF (spec §14.4)', () => {
  it('fetches the token from /api/auth/me before the first state-changing request', async () => {
    responses.push(json(200, ME), json(200, { ok: true }));
    await apiRequest('/api/requests', { method: 'POST', body: { a: 1 } });
    expect(calls.map((c) => c.url)).toEqual(['/api/auth/me', '/api/requests']);
    expect(header(calls[1], CSRF_HEADER)).toBe(ME.csrfToken);
    expect(header(calls[1], 'content-type')).toBe('application/json');
    expect(calls[1]?.init.body).toBe('{"a":1}');
  });

  it('reuses the stored token and never sends it on reads', async () => {
    setCsrfToken('stored-token-0000');
    responses.push(json(200, {}), json(200, {}));
    await apiRequest('/api/x', { method: 'PATCH', body: {} });
    await apiRequest('/api/x');
    expect(header(calls[0], CSRF_HEADER)).toBe('stored-token-0000');
    expect(header(calls[1], CSRF_HEADER)).toBeNull();
  });

  it('refreshes the token once after CSRF_INVALID and retries', async () => {
    setCsrfToken('stale-token-00000');
    responses.push(json(403, errorBody('CSRF_INVALID')), json(200, ME), json(200, { ok: true }));
    await expect(apiRequest('/api/x', { method: 'POST' })).resolves.toEqual({ ok: true });
    expect(calls.map((c) => c.url)).toEqual(['/api/x', '/api/auth/me', '/api/x']);
    expect(header(calls[2], CSRF_HEADER)).toBe(ME.csrfToken);
  });

  it('gives up after a second CSRF_INVALID', async () => {
    setCsrfToken('stale-token-00000');
    responses.push(
      json(403, errorBody('CSRF_INVALID')),
      json(200, ME),
      json(403, errorBody('CSRF_INVALID')),
    );
    await expect(apiRequest('/api/x', { method: 'POST' })).rejects.toMatchObject({
      code: 'CSRF_INVALID',
    });
  });

  it('sends without a token when there is no session yet (e.g. login) and stays quiet', async () => {
    const onUnauthenticated = jest.fn();
    const unregister = registerApiHandlers({ onUnauthenticated });
    responses.push(json(401, errorBody('UNAUTHENTICATED')), json(200, { mfaRequired: true }));
    await apiRequest('/api/auth/login', { method: 'POST', body: {} });
    expect(header(calls[1], CSRF_HEADER)).toBeNull();
    expect(onUnauthenticated).not.toHaveBeenCalled();
    unregister();
  });

  it('sends FormData as multipart (no JSON content type)', async () => {
    setCsrfToken('stored-token-0000');
    responses.push(json(200, {}));
    const form = new FormData();
    form.append('category', 'QUOTATION');
    await apiRequest('/api/attachments', { method: 'POST', body: form });
    expect(calls[0]?.init.body).toBe(form);
    expect(header(calls[0], 'content-type')).toBeNull();
  });
});

describe('apiRequest: authentication outcomes', () => {
  it('UNAUTHENTICATED clears the token and notifies the login redirect', async () => {
    setCsrfToken('stored-token-0000');
    const onUnauthenticated = jest.fn();
    const unregister = registerApiHandlers({ onUnauthenticated });
    responses.push(
      json(401, errorBody('UNAUTHENTICATED')),
      json(401, errorBody('UNAUTHENTICATED')),
      json(200, {}),
    );
    await expect(apiRequest('/api/x')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    // The token was cleared: the next mutation asks /api/auth/me again.
    await apiRequest('/api/y', { method: 'POST' });
    expect(calls[1]?.url).toBe('/api/auth/me');
    unregister();
  });

  it('REAUTH_REQUIRED opens the dialog and retries once when confirmed', async () => {
    setCsrfToken('stored-token-0000');
    const requestReauth = jest.fn(() => Promise.resolve(true));
    const unregister = registerApiHandlers({ requestReauth });
    responses.push(json(401, errorBody('REAUTH_REQUIRED')), json(200, { done: true }));
    await expect(apiRequest('/api/approvals/x/approve', { method: 'POST' })).resolves.toEqual({
      done: true,
    });
    expect(requestReauth).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    unregister();
  });

  it('REAUTH_REQUIRED fails when the user cancels', async () => {
    setCsrfToken('stored-token-0000');
    const unregister = registerApiHandlers({ requestReauth: () => Promise.resolve(false) });
    responses.push(json(401, errorBody('REAUTH_REQUIRED')));
    await expect(apiRequest('/api/x', { method: 'POST' })).rejects.toMatchObject({
      code: 'REAUTH_REQUIRED',
    });
    unregister();
  });

  it('does not ask for re-auth when allowReauth is false', async () => {
    setCsrfToken('stored-token-0000');
    const requestReauth = jest.fn(() => Promise.resolve(true));
    const unregister = registerApiHandlers({ requestReauth });
    responses.push(json(401, errorBody('REAUTH_REQUIRED')));
    await expect(
      apiRequest('/api/auth/reauth', { method: 'POST', allowReauth: false }),
    ).rejects.toMatchObject({
      code: 'REAUTH_REQUIRED',
    });
    expect(requestReauth).not.toHaveBeenCalled();
    unregister();
  });

  it('fetchSession validates MeResponse, stores the token and deduplicates calls', async () => {
    responses.push(json(200, ME));
    const [first, second] = await Promise.all([fetchSession(), fetchSession()]);
    expect(first).toEqual(second);
    expect(calls).toHaveLength(1);
    responses.push(json(200, {}));
    await apiRequest('/api/x', { method: 'POST' });
    expect(header(calls[1], CSRF_HEADER)).toBe(ME.csrfToken);
  });
});
