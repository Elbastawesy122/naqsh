// F3 unit tests: Argon2id, TOTP (RFC 6238 vectors), secret box, OTP hashing, password policy,
// rate limiter and CSRF token derivation.
import { csrfTokenFor } from '../../../core/http/csrf.js';
import { isCommonPassword } from '../crypto/common-passwords.js';
import {
  hashPassword,
  needsRehash,
  passwordProblem,
  verifyAgainstDummy,
  verifyPassword,
} from '../crypto/password.js';
import { createSecretBox, hashOtp, newOtpCode, otpMatches, sha256Hex } from '../crypto/secrets.js';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  hotp,
  otpauthUri,
  totpAt,
  verifyTotp,
} from '../crypto/totp.js';
import { createAuthRateLimiter } from '../rate-limit.js';

const FAST = { memoryKiB: 1024, passes: 2, parallelism: 1 };

describe('Argon2id password hashing (§14.1)', () => {
  it('produces a PHC argon2id string that verifies, with a random salt', async () => {
    const one = await hashPassword('correct horse battery', FAST);
    const two = await hashPassword('correct horse battery', FAST);
    expect(one).toMatch(/^\$argon2id\$v=19\$m=1024,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
    expect(one).not.toBe(two);
    await expect(verifyPassword('correct horse battery', one)).resolves.toBe(true);
    await expect(verifyPassword('correct horse batterx', one)).resolves.toBe(false);
  });

  it('never matches a malformed stored value, and flags weak parameters for rehash', async () => {
    await expect(verifyPassword('x', 'md5$abc')).resolves.toBe(false);
    const weak = await hashPassword('another long password', FAST);
    expect(needsRehash(weak)).toBe(true);
    expect(needsRehash(await hashPassword('another long password'))).toBe(false);
  });

  it('the dummy verification for unknown accounts always fails', async () => {
    await expect(verifyAgainstDummy('anything at all')).resolves.toBe(false);
  });
});

describe('password policy (§14.2)', () => {
  it.each([
    ['short1!', 'too_short'],
    ['Password2026!', 'common'],
    ['qwerty123456', 'common'],
    ['123456789012', 'common'],
    ['aaaaaaaaaaaaaa', 'common'],
    ['abcabcabcabc', 'common'],
    ['P@ssw0rd!!2025', 'common'],
    ['naqsh1234567', 'common'],
  ])('%s → %s', (password, problem) => {
    expect(passwordProblem(password)).toBe(problem);
  });

  it('accepts a long, uncommon password and rejects one containing the email name', () => {
    expect(passwordProblem('tide-lantern-olive-93')).toBeUndefined();
    expect(passwordProblem('fatimah-loves-blue-sea', 'fatimah@example.com')).toBe('contains_email');
    expect(isCommonPassword('the river bends twice')).toBe(false);
  });
});

describe('TOTP (RFC 6238 / RFC 4226)', () => {
  // RFC 4226 Appendix D: secret "12345678901234567890".
  const rfcSecret = Buffer.from('12345678901234567890');
  it.each([
    [0, '755224'],
    [1, '287082'],
    [9, '520489'],
  ])('HOTP counter %d → %s', (counter, code) => {
    expect(hotp(rfcSecret, counter)).toBe(code);
  });

  it('RFC 6238 SHA-1 vector at T=59 s (8-digit 94287082 → 6-digit 287082)', () => {
    expect(totpAt(base32Encode(rfcSecret), new Date(59_000))).toBe('287082');
  });

  it('base32 round-trips and secrets are 160 bits', () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(secret))).toBe(secret);
  });

  it('accepts ±1 step and reports the matched counter; rejects others', () => {
    const secret = generateTotpSecret();
    const now = new Date('2026-11-16T10:00:15Z');
    const step = Math.floor(now.getTime() / 30_000);
    expect(verifyTotp(secret, totpAt(secret, now), now)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, new Date(now.getTime() - 30_000)), now)).toBe(
      step - 1,
    );
    expect(verifyTotp(secret, totpAt(secret, new Date(now.getTime() + 30_000)), now)).toBe(
      step + 1,
    );
    expect(
      verifyTotp(secret, totpAt(secret, new Date(now.getTime() - 90_000)), now),
    ).toBeUndefined();
    expect(verifyTotp(secret, 'abcdef', now)).toBeUndefined();
  });

  it('builds an otpauth URI with issuer and account', () => {
    expect(otpauthUri('ABC', 'a@b.test')).toBe(
      'otpauth://totp/Naqsh:a%40b.test?secret=ABC&issuer=Naqsh&algorithm=SHA1&digits=6&period=30',
    );
  });
});

describe('secret box, tokens and OTP hashing', () => {
  const key = Buffer.alloc(32, 3).toString('base64');

  it('seals with AES-256-GCM and detects tampering or a wrong key', () => {
    const box = createSecretBox(key);
    const sealed = box.seal('JBSWY3DPEHPK3PXP');
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(box.open(sealed)).toBe('JBSWY3DPEHPK3PXP');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => box.open(parts.join('.'))).toThrow();
    expect(() => createSecretBox(Buffer.alloc(32, 4).toString('base64')).open(sealed)).toThrow();
    expect(() => createSecretBox('c2hvcnQ=')).toThrow();
  });

  it('hashes OTP codes per user with a nonce, so equal codes never collide', () => {
    const code = newOtpCode();
    expect(code).toMatch(/^\d{6}$/);
    const a = hashOtp('k'.repeat(32), 'EMAIL_OTP', 'user-a', code);
    const b = hashOtp('k'.repeat(32), 'EMAIL_OTP', 'user-a', code);
    expect(a).not.toBe(b);
    expect(otpMatches('k'.repeat(32), 'EMAIL_OTP', 'user-a', code, a)).toBe(true);
    expect(otpMatches('k'.repeat(32), 'EMAIL_OTP', 'user-b', code, a)).toBe(false);
    expect(otpMatches('x'.repeat(32), 'EMAIL_OTP', 'user-a', code, a)).toBe(false);
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('derives a CSRF token per session that differs across sessions and keys', () => {
    const one = csrfTokenFor('s'.repeat(32), 'session-1');
    expect(one).toBe(csrfTokenFor('s'.repeat(32), 'session-1'));
    expect(one).not.toBe(csrfTokenFor('s'.repeat(32), 'session-2'));
    expect(one).not.toBe(csrfTokenFor('t'.repeat(32), 'session-1'));
  });
});

describe('auth rate limiter (CFG-10, D-42)', () => {
  it('limits per email and per client independently, and resets after the window', () => {
    const limiter = createAuthRateLimiter({ windowMs: 60_000, perEmail: 2, perClient: 3 });
    const t0 = new Date(0);
    limiter.hit('login', { email: 'a@x.test', client: '1.1.1.1' }, t0);
    limiter.hit('login', { email: 'A@x.test', client: '1.1.1.1' }, t0);
    expect(() => {
      limiter.hit('login', { email: 'a@x.test', client: '2.2.2.2' }, t0);
    }).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }) as Error);
    limiter.hit('login', { email: 'b@x.test', client: '2.2.2.2' }, t0);
    limiter.hit('login', { email: 'c@x.test', client: '1.1.1.1' }, t0); // client 1.1.1.1: 3rd
    expect(() => {
      limiter.hit('login', { email: 'd@x.test', client: '1.1.1.1' }, t0);
    }).toThrow();
    // Other actions have their own buckets; a new window starts clean.
    limiter.hit('forgot', { email: 'a@x.test', client: '1.1.1.1' }, t0);
    limiter.hit('login', { email: 'a@x.test', client: '1.1.1.1' }, new Date(60_001));
  });
});
