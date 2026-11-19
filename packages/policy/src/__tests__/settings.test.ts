import {
  OUTBOX_MAX_AGE_SECONDS,
  OUTBOX_RETRY_SECONDS,
  OUTBOX_RETRY_STEADY_SECONDS,
  SettingKey as ContractSettingKey,
} from '@naqsh/contracts';

import { PolicyInputError } from '../errors.js';
import { fromHalalas, toHalalas } from '../money.js';
import {
  ACTIVE_POLICY_VERSION,
  FIN_POL_007_V2_0,
  findPolicyVersion,
  POLICY_VERSIONS,
  PolicyVersionSchema,
} from '../policy-version.js';
import {
  DEFAULT_SETTINGS,
  resolveSettings,
  SETTING_KEYS,
  SettingsSchema,
  validateSettingValue,
} from '../settings.js';

describe('policy version (CFG-01, §5.1, §16.3)', () => {
  it('keeps FIN-POL-007 v2.0 (10,000 / 50,000) for its cycles; the active version is v2.1', () => {
    expect(ACTIVE_POLICY_VERSION).not.toBe(FIN_POL_007_V2_0);
    expect(ACTIVE_POLICY_VERSION.version).toBe('2.1');
    expect(FIN_POL_007_V2_0).toEqual({
      code: 'FIN-POL-007',
      version: '2.0',
      effectiveFrom: '2026-01-01',
      thresholds: { financeFrom: '10000.00', ceoFrom: '50000.00' },
    });
    expect(Object.isFrozen(FIN_POL_007_V2_0)).toBe(true);
    for (const p of POLICY_VERSIONS) expect(PolicyVersionSchema.safeParse(p).success).toBe(true);
  });

  it('keeps the thresholds out of the app settings', () => {
    expect(SETTING_KEYS.filter((k) => k.startsWith('CFG-01'))).toEqual([]);
  });

  it('finds the version stored on a cycle, or null', () => {
    expect(findPolicyVersion({ code: 'FIN-POL-007', version: '2.0' })).toBe(FIN_POL_007_V2_0);
    expect(findPolicyVersion({ code: 'FIN-POL-007', version: '1.0' })).toBeNull();
    expect(() => findPolicyVersion({ code: '', version: '2.0' })).toThrow(PolicyInputError);
  });
});

describe('settings catalog (§16.3)', () => {
  it('has the reviewed defaults of §16.3', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      'CFG-02': 3,
      'CFG-03.allowed_file_types': ['PDF', 'DOCX', 'XLSX', 'JPG', 'PNG'],
      'CFG-03.max_file_size_bytes': 5 * 1024 * 1024,
      'CFG-04.overdue_business_days': 2,
      'CFG-04.work_days': ['SUN', 'MON', 'TUE', 'WED', 'THU'],
      'CFG-05.reminder_interval_business_days': 1,
      'CFG-05.reminders_before_escalation': 2,
      'CFG-06': 'SENIOR_MANAGEMENT',
      'CFG-07.expiry_warning_hours': 48,
      'CFG-07.max_duration_days': 90,
      'CFG-08.split_window_days': 14,
      'CFG-08.duplicate_window_days': 7,
      'CFG-08.duplicate_amount_tolerance_percent': 1,
      'CFG-08.related_window_days': 30,
      'CFG-08.related_similarity_threshold': 0.6,
      'CFG-09.inactivity_minutes': 30,
      'CFG-09.absolute_session_hours': 8,
      'CFG-09.reauth_window_minutes': 10,
      'CFG-10.otp_validity_minutes': 10,
      'CFG-10.otp_max_attempts': 5,
      'CFG-12.backup_time': '02:00',
      'CFG-12.backup_retention_days': 30,
      'CFG-13.weekly_report_day': 'SUN',
      'CFG-13.weekly_report_time': '08:00',
      'CFG-13.recipients': ['SENIOR_MANAGEMENT', 'FINANCE_MANAGER'],
      'CFG-15.exception_realert_hours': 24,
    });
  });

  it('reuses the F1 outbox constants for CFG-11 instead of duplicating them', () => {
    expect(DEFAULT_SETTINGS['CFG-11.retry_schedule_seconds']).toEqual([...OUTBOX_RETRY_SECONDS]);
    expect(DEFAULT_SETTINGS['CFG-11.steady_retry_seconds']).toBe(OUTBOX_RETRY_STEADY_SECONDS);
    expect(DEFAULT_SETTINGS['CFG-11.max_event_age_hours'] * 3600).toBe(OUTBOX_MAX_AGE_SECONDS);
  });

  it('validates its own defaults and matches the F1 SettingKey format', () => {
    expect(SettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
    for (const key of SETTING_KEYS) expect(ContractSettingKey.safeParse(key).success).toBe(true);
    expect(SETTING_KEYS).toHaveLength(Object.keys(DEFAULT_SETTINGS).length);
  });

  it('merges stored overrides over the defaults', () => {
    expect(resolveSettings()).toEqual(DEFAULT_SETTINGS);
    const resolved = resolveSettings({ 'CFG-02': 4, 'CFG-04.holidays': ['2026-12-02'] });
    expect(resolved['CFG-02']).toBe(4);
    expect(resolved['CFG-04.holidays']).toEqual(['2026-12-02']);
    expect(resolved['CFG-07.max_duration_days']).toBe(90);
  });

  it.each([
    ['an unknown key', { 'CFG-99': 1 }],
    ['a typo in a key', { 'CFG-07.max_duration_day': 30 }],
    ['an invalid value', { 'CFG-02': 0 }],
  ])('refuses %s', (_label, stored) => {
    expect(() => resolveSettings(stored)).toThrow(PolicyInputError);
  });

  it.each([
    ['CFG-02', 2, true],
    ['CFG-02', 2.5, false],
    ['CFG-03.max_file_size_bytes', 5 * 1024 * 1024 + 1, false],
    ['CFG-03.allowed_file_types', ['PDF', 'PDF'], false],
    ['CFG-03.allowed_file_types', ['EXE'], false],
    ['CFG-04.work_days', [], false],
    ['CFG-04.work_days', ['SUN', 'SUN'], false],
    ['CFG-04.holidays', ['2026-12-02', '2026-12-02'], false],
    ['CFG-04.holidays', ['02/12/2026'], false],
    ['CFG-06', 'CEO', true],
    ['CFG-06', 'BOARD', false],
    ['CFG-08.duplicate_amount_tolerance_percent', 0.25, true],
    ['CFG-08.duplicate_amount_tolerance_percent', 0.125, false],
    ['CFG-08.duplicate_amount_tolerance_percent', 0, false],
    ['CFG-08.related_similarity_threshold', 1, true],
    ['CFG-08.related_similarity_threshold', 1.1, false],
    ['CFG-12.backup_time', '23:59', true],
    ['CFG-12.backup_time', '24:00', false],
    ['CFG-13.monthly_report_day', 'LAST_DAY', false],
  ])('validateSettingValue(%s, %j) valid=%s', (key, value, valid) => {
    if (valid) {
      expect(validateSettingValue(key, value)).toEqual(value);
    } else {
      expect(() => validateSettingValue(key, value)).toThrow(PolicyInputError);
    }
  });

  it('refuses an unknown key in validateSettingValue', () => {
    expect(() => validateSettingValue('CFG-14.ai_enabled', true)).toThrow(
      /Unknown setting CFG-14.ai_enabled/,
    );
  });
});

describe('money helpers', () => {
  it.each([
    ['0.05', 5n],
    ['0.00', 0n],
    ['9999.99', 999999n],
    ['999999999999.99', 99999999999999n],
  ])('%s ⇄ %s halalas', (money, halalas) => {
    expect(toHalalas(money)).toBe(halalas);
    expect(fromHalalas(halalas)).toBe(money);
  });
});

describe('PolicyInputError', () => {
  it('names the rule and lists the issues', () => {
    try {
      resolveSettings({ 'CFG-02': 'three' });
      throw new Error('expected a PolicyInputError');
    } catch (error) {
      expect(error).toBeInstanceOf(PolicyInputError);
      const e = error as PolicyInputError;
      expect(e.name).toBe('PolicyInputError');
      expect(e.rule).toBe('resolveSettings');
      expect(e.issues.length).toBeGreaterThan(0);
      expect(e.message).toMatch(/^Invalid input for policy rule "resolveSettings": /);
    }
  });
});
