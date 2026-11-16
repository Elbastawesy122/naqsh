// The API settings catalog is F5's catalog (§16.3, docs/backend-core.md §3 B). Storage, step-up
// and audit over HTTP are covered by http.db.test.ts and core-services.db.test.ts.
import { SettingKey as SettingKeyContract } from '@naqsh/contracts';
import {
  DEFAULT_SETTINGS,
  SETTING_KEYS as POLICY_SETTING_KEYS,
  SettingsSchema,
} from '@naqsh/policy';

import type { Tx } from '../db/client.js';
import { AppError } from '../errors.js';
import { isSettingKey, SETTING_KEYS, SETTINGS } from '../settings/definitions.js';
import { updateSetting } from '../settings/settings.service.js';

describe('setting definitions come from @naqsh/policy', () => {
  it('exposes exactly the policy settings, in the policy order', () => {
    expect(SETTING_KEYS).toEqual(POLICY_SETTING_KEYS);
    expect(Object.keys(SETTINGS)).toEqual([...POLICY_SETTING_KEYS]);
  });

  it.each(POLICY_SETTING_KEYS)(
    '%s: F1-valid key, policy schema, policy default, description',
    (key) => {
      expect(isSettingKey(key)).toBe(true);
      expect(SettingKeyContract.safeParse(key).success).toBe(true);
      expect(SETTINGS[key].schema).toBe(SettingsSchema.shape[key]);
      expect(SETTINGS[key].default).toEqual(DEFAULT_SETTINGS[key]);
      expect(SETTINGS[key].description).toMatch(/\S/);
    },
  );

  it('defaults are exactly DEFAULT_SETTINGS and pass the full policy schema', () => {
    const defaults = Object.fromEntries(SETTING_KEYS.map((key) => [key, SETTINGS[key].default]));
    expect(defaults).toEqual(DEFAULT_SETTINGS);
    expect(SettingsSchema.safeParse(defaults).success).toBe(true);
  });

  it('a default cannot be mutated through the API catalog', () => {
    const holidays = SETTINGS['CFG-04.holidays'].default;
    expect(Object.isFrozen(holidays)).toBe(true);
    expect(() => holidays.push('2026-12-01')).toThrow(/not extensible/);
    expect(DEFAULT_SETTINGS['CFG-04.holidays']).toEqual([]);
  });

  it('does not turn code-owned values into settings (CFG-01 policy version, CFG-14 AI)', () => {
    for (const key of ['CFG-01', 'CFG-14', 'CFG-14.enabled', 'CFG-99.nothing', 'toString']) {
      expect(isSettingKey(key)).toBe(false);
    }
  });
});

describe('updateSetting validates with the policy schema before touching the database', () => {
  // Any database access fails the test: rejection must happen before the transaction is used.
  const tx = new Proxy({} as Tx, {
    get: (_target, property) => {
      throw new Error(`database touched: ${String(property)}`);
    },
  });
  const attempt = (key: string, value: unknown) =>
    updateSetting(tx, {
      key,
      value,
      reason: 'test',
      actorUserId: 'usr_test',
      correlationId: 'cor_test',
      now: new Date(),
    });

  it.each<[string, unknown]>([
    ['CFG-02', 0],
    ['CFG-02', 2.5],
    ['CFG-03.allowed_file_types', ['PDF', 'EXE']],
    ['CFG-03.allowed_file_types', ['PDF', 'PDF']],
    ['CFG-03.allowed_file_types', []],
    ['CFG-03.max_file_size_bytes', 5 * 1024 * 1024 + 1],
    ['CFG-04.work_days', ['SUN', 'FUNDAY']],
    ['CFG-04.holidays', ['2026-02-30']],
    ['CFG-04.holidays', ['2026-12-01', '2026-12-01']],
    ['CFG-06', 'NOBODY'],
    ['CFG-08.duplicate_amount_tolerance_percent', 1.234],
    ['CFG-08.related_similarity_threshold', 1.5],
    ['CFG-09.inactivity_minutes', '30'],
    ['CFG-09.reauth_window_minutes', null],
    ['CFG-11.retry_schedule_seconds', []],
    ['CFG-12.backup_time', '24:00'],
    ['CFG-13.monthly_report_day', 'LAST_DAY'],
    ['CFG-13.recipients', ['SENIOR_MANAGEMENT', 'NOT_A_ROLE']],
  ])('rejects %s = %j as VALIDATION_FAILED', async (key, value) => {
    expect(SettingsSchema.shape[key as keyof typeof SettingsSchema.shape].safeParse(value)).toEqual(
      expect.objectContaining({ success: false }),
    );
    const error: unknown = await attempt(key, value).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((error as AppError).details?.every((d) => d.path.startsWith('value'))).toBe(true);
  });

  it.each(['CFG-01', 'CFG-14', 'CFG-99.nothing'])(
    'rejects unknown key %s as NOT_FOUND',
    async (key) => {
      await expect(attempt(key, 1)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
  );
});
