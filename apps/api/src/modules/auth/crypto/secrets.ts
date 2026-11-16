// Small crypto helpers for F3 (§14.2, §14.5).
//
// - TOTP secrets at rest: AES-256-GCM with TOTP_ENCRYPTION_KEY (a key separate from every other
//   secret, §14.5). Stored as `v1.<iv b64url>.<tag b64url>.<ciphertext b64url>`.
// - One-time tokens (invitation, reset): 256-bit random, base64url; the database keeps only the
//   SHA-256 hex (same scheme as session tokens), so a database leak exposes no usable token.
// - Email OTP codes: 6 digits; stored as `<nonce>.<HMAC-SHA256(AUTH_SECRET, purpose|user|nonce|code)>`
//   so equal codes never collide on the unique token_hash and can't be brute-forced offline
//   without the server key.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

export interface SecretBox {
  seal(plaintext: string): string;
  open(sealed: string): string;
}

export const createSecretBox = (keyBase64: string): SecretBox => {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('TOTP_ENCRYPTION_KEY must be 32 bytes');
  return {
    seal: (plaintext) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return ['v1', iv, tag, ciphertext]
        .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
        .join('.');
    },
    open: (sealed) => {
      const [version, iv, tag, ciphertext] = sealed.split('.');
      if (version !== 'v1' || !iv || !tag || ciphertext === undefined)
        throw new Error('Unsupported sealed value');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    },
  };
};

export const newOpaqueToken = (): string => randomBytes(32).toString('base64url');
export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

export const newOtpCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');

const otpMac = (secret: string, purpose: string, userId: string, nonce: string, code: string) =>
  createHmac('sha256', secret)
    .update(`otp|${purpose}|${userId}|${nonce}|${code}`, 'utf8')
    .digest('hex');

export const hashOtp = (secret: string, purpose: string, userId: string, code: string): string => {
  const nonce = randomBytes(12).toString('base64url');
  return `${nonce}.${otpMac(secret, purpose, userId, nonce, code)}`;
};

export const otpMatches = (
  secret: string,
  purpose: string,
  userId: string,
  code: string,
  stored: string,
): boolean => {
  const [nonce, mac] = stored.split('.');
  if (!nonce || !mac) return false;
  const expected = Buffer.from(otpMac(secret, purpose, userId, nonce, code), 'hex');
  const actual = Buffer.from(mac, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};
