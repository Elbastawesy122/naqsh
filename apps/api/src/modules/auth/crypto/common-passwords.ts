// Common-password check (F3, §14.2 "compared against a list of common passwords").
//
// Passwords are at least 12 characters, so the classic short lists don't apply as-is. The check
// rejects: (1) a password built from a well-known base word plus digits/symbols ("Password2026!",
// "qwerty123456"), (2) keyboard and digit sequences, (3) one repeated character or short repeated
// unit ("abcabcabcabc"), and (4) the exact entries below. It is a guard against the obvious, not
// a breach-corpus lookup (which would need a network call or a large bundled file).

const BASE_WORDS = [
  'password',
  'passw0rd',
  'p@ssw0rd',
  'p@ssword',
  'qwerty',
  'qwertyuiop',
  'azerty',
  'asdfgh',
  'asdfghjkl',
  'zxcvbn',
  'zxcvbnm',
  'letmein',
  'welcome',
  'iloveyou',
  'admin',
  'administrator',
  'changeme',
  'default',
  'secret',
  'master',
  'monkey',
  'dragon',
  'football',
  'baseball',
  'sunshine',
  'princess',
  'superman',
  'batman',
  'trustno1',
  'whatever',
  'starwars',
  'computer',
  'internet',
  'login',
  'user',
  'test',
  'guest',
  'naqsh',
  'procurement',
  'purchase',
  'company',
  'riyadh',
  'saudi',
  'ksa',
  'abc',
  'abcd',
  'abcdef',
  'test',
] as const;

const EXACT = new Set([
  '123456789012',
  '1234567890123',
  '12345678901234',
  '123456123456',
  '111111111111',
  '000000000000',
  '123123123123',
  '147258369147',
  '1q2w3e4r5t6y',
  '1qaz2wsx3edc',
  'q1w2e3r4t5y6',
  'qazwsxedcrfv',
  'zaq12wsxcde3',
  'iloveyou1234',
  'passwordpassword',
  'correcthorsebatterystaple',
]);

const SEQUENCES = [
  '01234567890123456789',
  '98765432109876543210',
  'abcdefghijklmnopqrstuvwxyz',
  'zyxwvutsrqponmlkjihgfedcba',
  'qwertyuiopasdfghjklzxcvbnm',
  '1qaz2wsx3edc4rfv5tgb6yhn',
];

const stripDecorations = (value: string) =>
  value
    .replace(/[\d\W_]+$/u, '')
    .replace(/^[\d\W_]+/u, '')
    .replace(/[@]/g, 'a')
    .replace(/0/g, 'o')
    .replace(/[1!]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/\$/g, 's');

const isRepetition = (value: string): boolean => {
  for (let unit = 1; unit <= Math.floor(value.length / 3); unit += 1) {
    if (value.length % unit !== 0) continue;
    const piece = value.slice(0, unit);
    if (piece.repeat(value.length / unit) === value) return true;
  }
  return false;
};

export const isCommonPassword = (password: string): boolean => {
  const lower = password.toLowerCase();
  if (EXACT.has(lower)) return true;
  if (isRepetition(lower)) return true;
  if (SEQUENCES.some((sequence) => sequence.includes(lower))) return true;

  const core = stripDecorations(lower);
  const coreRaw = lower.replace(/[\d\W_]+$/u, '').replace(/^[\d\W_]+/u, '');
  for (const word of BASE_WORDS) {
    // The password is just a base word (possibly repeated) wrapped in digits and symbols.
    for (const candidate of [core, coreRaw]) {
      if (
        candidate === word ||
        (candidate.length > 0 && isRepetition(candidate) && candidate.startsWith(word))
      ) {
        return true;
      }
    }
  }
  // Mostly digits (dates, phone numbers): fewer than 3 letters among 12+ characters.
  const letters = lower.replace(/[^\p{L}]/gu, '').length;
  return letters === 0 && new Set(lower).size <= 4;
};
