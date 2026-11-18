// Minimal HTTP client for the responsive check (CI only). It talks to the job-local web origin,
// which forwards /api/* to a job-local API on a throwaway PostgreSQL service. Accounts are created
// through the demo signup with random passwords generated per run; nothing here is a real
// credential and nothing is printed.
import { createHmac, randomBytes } from 'node:crypto';

export const ORIGIN = process.env['NAQSH_UI_ORIGIN'] ?? 'http://localhost:3100';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const base32Decode = (text) => {
  let bits = '';
  for (const c of text.replace(/=+$/, '').toUpperCase()) {
    bits += BASE32.indexOf(c).toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
};

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits), as the API uses. */
export const totp = (secret, now = Date.now()) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const h = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One signed-in user: cookie jar, CSRF token, TOTP secret (codes are single-use per window). */
export class Session {
  constructor(email) {
    this.email = email;
    this.password = `Ui-${randomBytes(18).toString('base64url')}-9`;
    this.cookies = {};
    this.csrf = undefined;
    this.secret = undefined;
    this.userId = undefined;
    this.lastCounter = -1;
  }

  async request(method, path, body) {
    const response = await fetch(ORIGIN + path, {
      method,
      redirect: 'manual',
      headers: {
        origin: ORIGIN,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.csrf ? { 'x-csrf-token': this.csrf } : {}),
        cookie: Object.entries(this.cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const i = pair.indexOf('=');
      this.cookies[pair.slice(0, i)] = pair.slice(i + 1);
    }
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text.slice(0, 200);
    }
    return { status: response.status, json };
  }

  /** A TOTP code from a window this user has not used yet. */
  async freshCode() {
    let counter = Math.floor(Date.now() / 30_000);
    if (counter <= this.lastCounter) {
      await sleep(30_000 - (Date.now() % 30_000) + 300);
      counter = Math.floor(Date.now() / 30_000);
    }
    this.lastCounter = counter;
    return totp(this.secret);
  }

  async signUp(role, fullName) {
    const r = await this.request('POST', '/api/auth/signup', {
      fullName,
      email: this.email,
      password: this.password,
      role,
    });
    if (r.status !== 201) throw new Error(`signup ${role}: HTTP ${String(r.status)}`);
    this.userId = r.json.userId;
    await this.signIn();
  }

  async signIn() {
    this.cookies = {};
    this.csrf = undefined;
    const login = await this.request('POST', '/api/auth/login', {
      email: this.email,
      password: this.password,
    });
    if (login.status !== 200) throw new Error(`login ${this.email}: HTTP ${String(login.status)}`);
    let me;
    if (this.secret === undefined) {
      const enroll = await this.request('POST', '/api/auth/mfa/totp/enroll', {});
      this.secret = new URL(enroll.json.otpauthUri).searchParams.get('secret');
      me = await this.request('POST', '/api/auth/mfa/totp/enroll/confirm', {
        code: await this.freshCode(),
      });
    } else {
      me = await this.request('POST', '/api/auth/mfa/totp/verify', {
        code: await this.freshCode(),
      });
    }
    if (me.status !== 200) throw new Error(`mfa ${this.email}: HTTP ${String(me.status)}`);
    this.csrf = me.json.csrfToken ?? (await this.request('GET', '/api/auth/me')).json.csrfToken;
  }

  /** Keeps the session usable (idle timeout): signs in again only when /api/auth/me refuses it. */
  async ensure() {
    const me = await this.request('GET', '/api/auth/me');
    if (me.status === 200) {
      this.csrf = me.json.csrfToken;
      return;
    }
    await this.signIn();
  }

  /** A state-changing call; performs the step-up (re-authentication) once if the API asks for it. */
  async call(method, path, body) {
    let r = await this.request(method, path, body);
    if (r.status === 403 && JSON.stringify(r.json).includes('REAUTH')) {
      const reauth = await this.request('POST', '/api/auth/reauth', {
        code: await this.freshCode(),
      });
      if (reauth.status >= 300)
        throw new Error(`reauth ${this.email}: HTTP ${String(reauth.status)}`);
      r = await this.request(method, path, body);
    }
    if (r.status >= 300) {
      throw new Error(
        `${method} ${path}: HTTP ${String(r.status)} ${JSON.stringify(r.json).slice(0, 200)}`,
      );
    }
    return r.json;
  }
}
