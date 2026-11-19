// Setting catalog used by the F2 settings infrastructure (§16.3). F2 owns the mechanism: reading
// app_settings with a fallback to the reviewed default, validating every change against the key's
// schema, and auditing it (settings.service.ts). It does NOT own the catalog of values.
//
// Ownership (§23.2, and the F1 contract note on `SettingKey`): keys, schemas and default values
// belong to F5. This file is only an adapter over `@naqsh/policy`: each key's schema is
// `SettingsSchema.shape[key]` and its default is `DEFAULT_SETTINGS[key]`, so a key added to or
// changed in F5's catalog is readable and editable through the same service and endpoints with no
// change here other than its description (the `Record<SettingKey, string>` below fails to compile
// until one is added).
//
// Never settings: CFG-01 (the policy version is code, F5), CFG-14 (AI switches, AI1's
// ai_settings), and the matrix thresholds (7,500 / 50,000 / 300,000 SAR in v2.1; part of the policy version, §16.3).
import {
  DEFAULT_SETTINGS,
  SETTING_KEYS as POLICY_SETTING_KEYS,
  SettingsSchema,
  type PolicySettings,
  type SettingKey,
} from '@naqsh/policy';

export type { SettingKey };
export type SettingValue<K extends SettingKey> = PolicySettings[K];

interface SettingDefinition<K extends SettingKey> {
  readonly schema: (typeof SettingsSchema.shape)[K];
  readonly default: SettingValue<K>;
  readonly description: string;
}

/** Display text for the settings screen; schemas and defaults come from F5 only. */
const DESCRIPTIONS: Readonly<Record<SettingKey, string>> = {
  'CFG-02': 'Supplier quotations required per request',
  'CFG-03.allowed_file_types': 'Allowed attachment file types',
  'CFG-03.max_file_size_bytes': 'Maximum attachment size (bytes, at most 5 MB)',
  'CFG-04.overdue_business_days': 'A step is overdue after this many business days',
  'CFG-04.work_days': 'Working days',
  'CFG-04.holidays': 'Public holidays (Riyadh dates, YYYY-MM-DD)',
  'CFG-05.reminder_interval_business_days': 'Reminder interval for an overdue step (business days)',
  'CFG-05.reminders_before_escalation': 'Reminders without a decision before escalation',
  'CFG-06': 'Escalation recipient role',
  'CFG-07.expiry_warning_hours': 'Warning before a delegation ends (hours)',
  'CFG-07.max_duration_days': 'Maximum delegation duration (days)',
  'CFG-08.split_window_days': 'Possible split: window (days)',
  'CFG-08.duplicate_window_days': 'Possible duplicate: window (days)',
  'CFG-08.duplicate_amount_tolerance_percent': 'Possible duplicate: amount tolerance (percent)',
  'CFG-08.related_window_days': 'Possible related request: window (days)',
  'CFG-08.related_similarity_threshold': 'Possible related request: minimum similarity (0–1)',
  'CFG-09.inactivity_minutes': 'Session inactivity limit (minutes)',
  'CFG-09.absolute_session_hours': 'Absolute session lifetime (hours)',
  'CFG-09.reauth_window_minutes': 'Re-authentication window for sensitive operations (minutes)',
  'CFG-10.otp_validity_minutes': 'OTP validity (minutes)',
  'CFG-10.otp_max_attempts': 'OTP maximum attempts',
  'CFG-11.retry_schedule_seconds': 'Outbox retry schedule (seconds)',
  'CFG-11.steady_retry_seconds': 'Outbox steady retry interval (seconds)',
  'CFG-11.max_event_age_hours': 'Outbox maximum event age (hours)',
  'CFG-12.backup_time': 'Daily backup time (Riyadh, HH:MM)',
  'CFG-12.backup_retention_days': 'Backup retention (days)',
  'CFG-12.record_retention_years':
    'Years after closing before a record is listed for disposal review (§20.3)',
  'CFG-13.weekly_report_day': 'Weekly report day',
  'CFG-13.weekly_report_time': 'Weekly report time (Riyadh, HH:MM)',
  'CFG-13.monthly_report_day': 'Monthly report day',
  'CFG-13.recipients': 'Report recipient roles',
  'CFG-15.exception_realert_hours': 'Re-alert interval for an open exception (hours)',
};

export const SETTING_KEYS: readonly SettingKey[] = POLICY_SETTING_KEYS;

// Defaults are frozen copies, so a caller that mutates a value returned by getSetting (e.g. an
// array default) can neither change F5's DEFAULT_SETTINGS nor the next caller's default.
export const SETTINGS = Object.freeze(
  Object.fromEntries(
    SETTING_KEYS.map((key) => [
      key,
      Object.freeze({
        schema: SettingsSchema.shape[key],
        default: Object.freeze(structuredClone(DEFAULT_SETTINGS[key])),
        description: DESCRIPTIONS[key],
      }),
    ]),
  ),
) as { readonly [K in SettingKey]: SettingDefinition<K> };

export const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);
