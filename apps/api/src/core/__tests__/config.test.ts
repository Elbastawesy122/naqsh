import { loadConfig } from '../config.js';

const SECRET = 'test-origin-secret-0123456789-abcdefghij';
const AUTH = 'test-auth-secret-0123456789-abcdefghijk';
const TOTP_KEY = Buffer.alloc(32, 7).toString('base64');
const valid = {
  DATABASE_URL: 'postgresql://app@127.0.0.1:5432/naqsh_dev',
  ORIGIN_SECRET: SECRET,
  APP_ORIGINS: 'https://naqsh.example, https://second.example',
  AUTH_SECRET: AUTH,
  TOTP_ENCRYPTION_KEY: TOTP_KEY,
};

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig(valid)).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      DATABASE_URL: valid.DATABASE_URL,
      ORIGIN_SECRET: SECRET,
      LOG_LEVEL: 'info',
      RATE_LIMIT_WINDOW_MS: 60_000,
      RATE_LIMIT_MAX: 300,
      SCHEDULER_ENABLED: false,
      BACKUP_IN_PROCESS: false,
      LEGACY_EVIDENCE_ENABLED: false,
      AI_CAPABILITIES_RELEASED: false,
      AI_GLOBAL_MONTHLY_CAP_USD: '0',
      DEMO_OPEN_SIGNUP: false,
      DEMO_SIGNUP_ROLES: [],
      APP_ORIGINS: ['https://naqsh.example', 'https://second.example'],
      AUTH_SECRET: AUTH,
      TOTP_ENCRYPTION_KEY: TOTP_KEY,
      INVITATION_TTL_HOURS: 72,
      RESET_TTL_MINUTES: 60,
      AUTH_RATE_LIMIT_WINDOW_MS: 900_000,
      AUTH_RATE_LIMIT_PER_EMAIL: 10,
      AUTH_RATE_LIMIT_PER_CLIENT: 30,
      STORAGE_DRIVER: 'filesystem',
      STORAGE_DIR: '.storage',
      STORAGE_REGION: 'auto',
      STORAGE_FORCE_PATH_STYLE: false,
    });
  });

  it('ignores unrelated environment variables and treats empty values as unset', () => {
    const config = loadConfig({ ...valid, PATH: '/usr/bin', PORT: '', SCHEDULER_ENABLED: 'true' });
    expect(config).not.toHaveProperty('PATH');
    expect(config.PORT).toBe(3000);
    expect(config.SCHEDULER_ENABLED).toBe(true);
  });

  it.each([
    ['DATABASE_URL missing', { ...valid, DATABASE_URL: undefined }, /DATABASE_URL/],
    [
      'APP_ORIGINS with a path',
      { ...valid, APP_ORIGINS: 'https://naqsh.example/app' },
      /APP_ORIGINS/,
    ],
    ['AUTH_SECRET too short', { ...valid, AUTH_SECRET: 'short' }, /AUTH_SECRET/],
    [
      'TOTP key of the wrong size',
      { ...valid, TOTP_ENCRYPTION_KEY: 'c2hvcnQ=' },
      /TOTP_ENCRYPTION_KEY/,
    ],
    ['ORIGIN_SECRET missing', { ...valid, ORIGIN_SECRET: undefined }, /ORIGIN_SECRET/],
    ['ORIGIN_SECRET too short', { ...valid, ORIGIN_SECRET: 'short-secret-value' }, /ORIGIN_SECRET/],
    ['DATABASE_URL not postgres', { ...valid, DATABASE_URL: 'mysql://x' }, /DATABASE_URL/],
    ['bad NODE_ENV', { ...valid, NODE_ENV: 'staging' }, /NODE_ENV/],
    ['bad flag', { ...valid, SCHEDULER_ENABLED: 'yes' }, /SCHEDULER_ENABLED/],
  ])('rejects %s', (_name, env, message) => {
    expect(() => loadConfig(env)).toThrow(message);
  });

  it('never echoes a secret value in the error', () => {
    const leaked = 'short-secret-value';
    expect(() => loadConfig({ ...valid, ORIGIN_SECRET: leaked })).toThrow(/ORIGIN_SECRET/);
    expect(() => loadConfig({ ...valid, ORIGIN_SECRET: leaked })).not.toThrow(leaked);
  });
});
