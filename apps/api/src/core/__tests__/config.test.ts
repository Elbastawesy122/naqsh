import { loadConfig } from '../config.js';

const SECRET = 'test-origin-secret-0123456789-abcdefghij';
const valid = { DATABASE_URL: 'postgresql://app@127.0.0.1:5432/naqsh_dev', ORIGIN_SECRET: SECRET };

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
    });
  });

  it('ignores unrelated environment variables and treats empty values as unset', () => {
    const config = loadConfig({ ...valid, PATH: '/usr/bin', PORT: '', SCHEDULER_ENABLED: 'true' });
    expect(config).not.toHaveProperty('PATH');
    expect(config.PORT).toBe(3000);
    expect(config.SCHEDULER_ENABLED).toBe(true);
  });

  it.each([
    ['DATABASE_URL missing', { ORIGIN_SECRET: SECRET }, /DATABASE_URL/],
    ['ORIGIN_SECRET missing', { DATABASE_URL: valid.DATABASE_URL }, /ORIGIN_SECRET/],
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
