// Stub upstream API for the Playwright smoke tests (F4). It stands in for the Railway API behind
// the same-origin rewrite and records what actually arrived, so the tests can prove that
// - the secret header is injected server-side (and a client-supplied one is replaced),
// - cookies flow both ways (first-party session cookie),
// - the CSRF header is sent on state-changing requests,
// - a Preview-mode server never forwards anything.
// It enforces the secret like the real API will (F2), and speaks the F1 ErrorResponse format.
// Test-only values; nothing here is a real credential.
import { createServer } from 'node:http';

import { E2E_ORIGIN_SECRET, STUB_PORT } from './constants.mjs';

const CSRF_TOKEN = 'e2e-csrf-token-0123456789';
const SESSION_COOKIE = 'naqsh_e2e_session';
const VALID_CODE = '123456';

/** @type {{ method: string, path: string, secretOk: boolean, secretSeen: string[], csrf: string | null, cookie: string | null, host: string | null, forwarding: Record<string, string | null> }[]} */
let log = [];
const reauthed = new Set();
const USER_ID = '0193a3a0-0000-7000-8000-000000000001';
const PROJECT_ID = '0193a3a0-0000-7000-8000-0000000000a1';
const SUPPLIER_ID = '0193a3a0-0000-7000-8000-0000000000b1';
const DEPARTMENT_ID = '0193a3a0-0000-7000-8000-0000000000c1';
let created = null;

/** Halalas arithmetic like the API: quantity × price, half-up to the halala. */
const lineTotal = (quantity, unitPrice) => {
  const [qw = '0', qf = ''] = quantity.split('.');
  const [pw = '0', pf = ''] = unitPrice.split('.');
  const q = BigInt(qw) * 1000n + BigInt(qf.padEnd(3, '0'));
  const p = BigInt(pw) * 100n + BigInt(pf.padEnd(2, '0'));
  return (q * p + 500n) / 1000n;
};
const money = (h) => `${(h / 100n).toString()}.${(h % 100n).toString().padStart(2, '0')}`;
const draftFrom = (input) => {
  const now = new Date().toISOString();
  const items = input.items.map((item, index) => ({
    lineNo: index + 1,
    description: item.description,
    quantity: item.quantity,
    unit: item.unit,
    unitPrice: item.unitPrice,
    lineTotal: money(lineTotal(item.quantity, item.unitPrice)),
  }));
  const total = input.items.reduce(
    (sum, item) => sum + lineTotal(item.quantity, item.unitPrice),
    0n,
  );
  return {
    id: '0193a3a0-0000-7000-8000-0000000000d1',
    requestNo: 'PR-2026-00001',
    projectId: input.projectId,
    departmentId: input.departmentId,
    requesterId: USER_ID,
    supplier: {
      id: SUPPLIER_ID,
      name: 'مؤسسة البناء',
      crNumber: null,
      vatNumber: null,
      capturedAt: now,
    },
    title: input.title,
    purpose: input.purpose ?? null,
    totalAmount: money(total),
    status: 'DRAFT',
    version: 1,
    requestedPriority: input.requestedPriority,
    priority: input.requestedPriority,
    urgencyReason: input.urgencyReason ?? null,
    budgetExceeded: input.budgetExceeded ?? null,
    budgetReason: input.budgetReason ?? null,
    quoteException: input.quoteException,
    quoteExceptionReason: input.quoteExceptionReason ?? null,
    supersedesRequestNo: null,
    cancelledAfterApproval: false,
    items,
    createdAt: now,
    updatedAt: now,
  };
};

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
};
const fail = (res, status, code, details) =>
  send(res, status, {
    error: {
      code,
      message: code,
      correlationId: `stub-${String(log.length)}`,
      ...(details ? { details } : {}),
    },
  });

const readBody = (req) =>
  new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
  });

const sessionOf = (req) => {
  const match = /(?:^|;\s*)naqsh_e2e_session=([^;]+)/.exec(req.headers.cookie ?? '');
  return match?.[1];
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://stub.local');

  // Test-control endpoints: reached directly by the tests, never through the Next.js proxy.
  if (url.pathname === '/__stub/health') return send(res, 200, { ok: true });
  if (url.pathname === '/__stub/log') return send(res, 200, log);
  if (url.pathname === '/__stub/reset') {
    log = [];
    reauthed.clear();
    created = null;
    return send(res, 200, { ok: true });
  }

  const raw = req.headers['x-origin-secret'];
  const secretSeen = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  const secretOk = secretSeen.length === 1 && secretSeen[0] === E2E_ORIGIN_SECRET;
  log.push({
    method: req.method ?? 'GET',
    path: `${url.pathname}${url.search}`,
    secretOk,
    // Record only whether a spoofed value got through; never echo the real secret.
    secretSeen: secretSeen.map((value) => (value === E2E_ORIGIN_SECRET ? '<configured>' : value)),
    csrf: typeof req.headers['x-csrf-token'] === 'string' ? req.headers['x-csrf-token'] : null,
    cookie: req.headers.cookie ?? null,
    host: req.headers.host ?? null,
    // Client-address and routing headers, to prove the proxy's allowlist (review finding M1).
    forwarding: Object.fromEntries(
      ['x-forwarded-for', 'x-real-ip', 'forwarded', 'x-forwarded-host', 'x-correlation-id'].map(
        (name) => [name, typeof req.headers[name] === 'string' ? req.headers[name] : null],
      ),
    ),
  });

  // Like the real API (F2): public requests without the secret header are rejected.
  if (!secretOk) return fail(res, 403, 'FORBIDDEN');

  const session = sessionOf(req);
  const stateChanging = !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? 'GET');
  // Like the real API (F3): login and the pre-MFA steps carry no CSRF token yet.
  const preMfa = url.pathname === '/api/auth/login' || url.pathname.startsWith('/api/auth/mfa/');
  if (stateChanging && !preMfa) {
    if (session === undefined) return fail(res, 401, 'UNAUTHENTICATED');
    if (req.headers['x-csrf-token'] !== CSRF_TOKEN) return fail(res, 403, 'CSRF_INVALID');
  }
  const body = stateChanging ? await readBody(req) : '';

  switch (url.pathname) {
    case '/api/health':
      return send(res, 200, { status: 'ok' });

    case '/api/auth/me': {
      // The stub signs every visitor in, so the shell can be exercised without F3.
      const id = session ?? `s${String(Date.now())}${String(Math.random()).slice(2, 8)}`;
      const headers =
        session === undefined
          ? { 'set-cookie': `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/` }
          : {};
      return send(
        res,
        200,
        {
          user: {
            id: '0193a3a0-0000-7000-8000-000000000001',
            email: 'e2e.user@example.test',
            fullName: 'مستخدم الاختبار',
            roles: ['REQUESTER', 'PROJECT_MANAGER'],
          },
          csrfToken: CSRF_TOKEN,
          session: { expiresAt: '2099-01-01T00:00:00Z', reauthValidUntil: null },
        },
        headers,
      );
    }

    case '/api/auth/login': {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = {};
      }
      if (parsed.password !== 'correct-password-123') {
        return fail(res, 401, 'UNAUTHENTICATED');
      }
      const id = `pre${String(Date.now())}`;
      return send(
        res,
        200,
        { mfaRequired: true, methods: ['TOTP', 'EMAIL_OTP'], totpEnrolled: true },
        { 'set-cookie': `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/` },
      );
    }

    case '/api/auth/mfa/totp/verify': {
      let code;
      try {
        code = JSON.parse(body).code;
      } catch {
        code = undefined;
      }
      if (code !== VALID_CODE) {
        return fail(res, 400, 'VALIDATION_FAILED', [{ path: 'code', message: 'الرمز غير صحيح.' }]);
      }
      return send(
        res,
        200,
        {
          user: {
            id: '0193a3a0-0000-7000-8000-000000000001',
            email: 'e2e.user@example.test',
            fullName: 'مستخدم الاختبار',
            roles: ['REQUESTER', 'PROJECT_MANAGER'],
          },
          csrfToken: CSRF_TOKEN,
          session: { expiresAt: '2099-01-01T00:00:00Z', reauthValidUntil: '2099-01-01T00:00:00Z' },
        },
        {
          'set-cookie': `${SESSION_COOKIE}=full${String(Date.now())}; HttpOnly; SameSite=Lax; Path=/`,
        },
      );
    }

    case '/api/auth/reauth': {
      let code;
      try {
        code = JSON.parse(body).code;
      } catch {
        code = undefined;
      }
      if (code !== VALID_CODE) {
        return fail(res, 400, 'VALIDATION_FAILED', [{ path: 'code', message: 'الرمز غير صحيح.' }]);
      }
      reauthed.add(session);
      return send(res, 200, { ok: true });
    }

    // Purchase requests (B1): just enough of the API for the create-draft flow.
    case '/api/lookups/projects':
      return send(res, 200, { items: [{ id: PROJECT_ID, label: 'برج الرياض' }] });
    case '/api/lookups/suppliers':
      return send(res, 200, { items: [{ id: SUPPLIER_ID, label: 'مؤسسة البناء' }] });
    case '/api/departments':
      return send(res, 200, { items: [{ id: DEPARTMENT_ID, name: 'المشتريات', isActive: true }] });
    case '/api/requests': {
      if (req.method !== 'POST')
        return send(res, 200, { items: [], page: 1, pageSize: 20, total: 0 });
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        return fail(res, 400, 'VALIDATION_FAILED');
      }
      created = draftFrom(input);
      return send(res, 201, created);
    }
    case '/api/requests/PR-2026-00001':
      return created ? send(res, 200, created) : fail(res, 404, 'NOT_FOUND');

    case '/api/__e2e/mutation':
      return send(res, 200, { ok: true });

    case '/api/__e2e/sensitive':
      if (!reauthed.has(session)) return fail(res, 401, 'REAUTH_REQUIRED');
      return send(res, 200, { ok: true });

    default:
      return fail(res, 404, 'NOT_FOUND');
  }
});

server.listen(STUB_PORT, '127.0.0.1', () => {
  console.log(`stub API listening on http://127.0.0.1:${String(STUB_PORT)}`);
});
