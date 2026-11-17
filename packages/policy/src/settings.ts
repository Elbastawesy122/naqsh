// Configurable values (§16.3, CFG-02 … CFG-15) with their reviewed defaults. F5 owns the default
// values (MODULE_OWNERSHIP); F2 stores overrides in `app_settings` and validates every change with
// `validateSettingValue` before writing it (Admin, step-up, audited). Policy functions never read
// settings themselves: the caller resolves them and passes the slice a rule needs.
//
// CFG-01 (the active policy version) lives in code: see policy-version.ts.
// CFG-14 (AI capability switches and caps) belongs to AI1's `ai_settings` (§13.2) and its cap is an
// external input (EX-18), so it is not defined here.
import {
  OUTBOX_MAX_AGE_SECONDS,
  OUTBOX_RETRY_SECONDS,
  OUTBOX_RETRY_STEADY_SECONDS,
  Role,
} from '@naqsh/contracts';
import { z } from 'zod';

import { parseInput } from './errors.js';

export const Weekday = z.enum(['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']);
export type Weekday = z.infer<typeof Weekday>;

const positiveInt = () => z.number().int().min(1);
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM (24 h)');
const uniqueList = <T extends z.ZodType>(item: T) =>
  z
    .array(item)
    .min(1)
    .refine((list) => new Set(list).size === list.length, { message: 'Values must be unique' });

/** The 5 MB limit is also a database CHECK (attachments_size_chk), so it cannot be raised here. */
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

export const SettingsSchema = z.strictObject({
  /** CFG-02: number of supplier quotations required for every request, whatever its value (D-29). */
  'CFG-02': positiveInt(),

  /** CFG-03: allowed file types and maximum size (D-31). */
  'CFG-03.allowed_file_types': uniqueList(z.enum(['PDF', 'DOCX', 'XLSX', 'JPG', 'PNG'])),
  'CFG-03.max_file_size_bytes': positiveInt().max(MAX_FILE_SIZE_BYTES),

  /** CFG-04: a step is overdue after this many business days from its arrival (ND-14). */
  'CFG-04.overdue_business_days': positiveInt(),
  /** CFG-04: working days (default Sunday to Thursday). */
  'CFG-04.work_days': uniqueList(Weekday),
  /** CFG-04: public holidays as Riyadh calendar dates (YYYY-MM-DD); none by default. */
  'CFG-04.holidays': z
    .array(z.iso.date())
    .refine((list) => new Set(list).size === list.length, { message: 'Values must be unique' }),

  /** CFG-05: reminder interval while a step stays overdue, in business days. */
  'CFG-05.reminder_interval_business_days': positiveInt(),
  /** CFG-05: reminders without a decision before the single escalation. */
  'CFG-05.reminders_before_escalation': positiveInt(),

  /** CFG-06: escalation recipient (notification only, ND-14). */
  'CFG-06': Role,

  /** CFG-07: warning before a delegation ends, in hours (ND-15). */
  'CFG-07.expiry_warning_hours': positiveInt(),
  /** CFG-07: maximum delegation duration, in days (ND-08). */
  'CFG-07.max_duration_days': positiveInt(),

  /** CFG-08: possible split across a matrix threshold: window in days (ND-05). */
  'CFG-08.split_window_days': positiveInt(),
  /** CFG-08: possible duplicate: window in days. */
  'CFG-08.duplicate_window_days': positiveInt(),
  /** CFG-08: possible duplicate: amounts differ by less than this percentage (two decimals max). */
  'CFG-08.duplicate_amount_tolerance_percent': z
    .number()
    .gt(0)
    .max(100)
    .refine((p) => Math.abs(p * 100 - Math.round(p * 100)) < 1e-9, {
      message: 'At most two decimals',
    }),
  /** CFG-08: possible related request: window in days. */
  'CFG-08.related_window_days': positiveInt(),
  /** CFG-08: possible related request: minimum item-description similarity (0–1). */
  'CFG-08.related_similarity_threshold': z.number().gt(0).max(1),

  /** CFG-09: session inactivity timeout, absolute session limit and step-up window (ND-11, ND-12). */
  'CFG-09.inactivity_minutes': positiveInt(),
  'CFG-09.absolute_session_hours': positiveInt(),
  'CFG-09.reauth_window_minutes': positiveInt(),

  /** CFG-10: OTP validity and attempts. The rate limits of CFG-10 have no value in §16.3 yet. */
  'CFG-10.otp_validity_minutes': positiveInt(),
  'CFG-10.otp_max_attempts': positiveInt(),

  /** CFG-11: outbox retry schedule and maximum event age (§12.7). */
  'CFG-11.retry_schedule_seconds': z.array(positiveInt()).min(1),
  'CFG-11.steady_retry_seconds': positiveInt(),
  'CFG-11.max_event_age_hours': positiveInt(),

  /** CFG-12: daily backup time (Riyadh) and retention (D-44). */
  'CFG-12.backup_time': clockTime,
  'CFG-12.backup_retention_days': positiveInt(),
  /**
   * §20.3 (D-56): records become eligible for a disposal review this many years after closing.
   * The spec gives the value (3, configurable) without a CFG number; it sits with retention here.
   */
  'CFG-12.record_retention_years': positiveInt().max(50),

  /** CFG-13: report schedule (Riyadh) and recipients (ND-15). */
  'CFG-13.weekly_report_day': Weekday,
  'CFG-13.weekly_report_time': clockTime,
  'CFG-13.monthly_report_day': z.enum(['FIRST_BUSINESS_DAY']),
  'CFG-13.recipients': uniqueList(Role),

  /** CFG-15: re-alert interval for an exception that stays open, in hours. */
  'CFG-15.exception_realert_hours': positiveInt(),
});

export type PolicySettings = z.infer<typeof SettingsSchema>;
export type SettingKey = keyof PolicySettings;

/** Reviewed default values (§16.3). */
export const DEFAULT_SETTINGS: Readonly<PolicySettings> = Object.freeze<PolicySettings>({
  'CFG-02': 3,
  'CFG-03.allowed_file_types': ['PDF', 'DOCX', 'XLSX', 'JPG', 'PNG'],
  'CFG-03.max_file_size_bytes': MAX_FILE_SIZE_BYTES,
  'CFG-04.overdue_business_days': 2,
  'CFG-04.work_days': ['SUN', 'MON', 'TUE', 'WED', 'THU'],
  'CFG-04.holidays': [],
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
  'CFG-11.retry_schedule_seconds': [...OUTBOX_RETRY_SECONDS],
  'CFG-11.steady_retry_seconds': OUTBOX_RETRY_STEADY_SECONDS,
  'CFG-11.max_event_age_hours': OUTBOX_MAX_AGE_SECONDS / 3600,
  'CFG-12.backup_time': '02:00',
  'CFG-12.backup_retention_days': 30,
  'CFG-12.record_retention_years': 3,
  'CFG-13.weekly_report_day': 'SUN',
  'CFG-13.weekly_report_time': '08:00',
  'CFG-13.monthly_report_day': 'FIRST_BUSINESS_DAY',
  'CFG-13.recipients': ['SENIOR_MANAGEMENT', 'FINANCE_MANAGER'],
  'CFG-15.exception_realert_hours': 24,
});

export const SETTING_KEYS = Object.freeze(
  Object.keys(SettingsSchema.shape),
) as readonly SettingKey[];

function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SettingsSchema.shape, key);
}

/**
 * Validates one value before F2 stores it in `app_settings`. Throws PolicyInputError for an unknown
 * key or an invalid value; returns the parsed value otherwise.
 */
export function validateSettingValue<K extends SettingKey>(
  key: K,
  value: unknown,
): PolicySettings[K];
export function validateSettingValue(key: string, value: unknown): unknown;
export function validateSettingValue(key: string, value: unknown): unknown {
  if (!isSettingKey(key)) {
    return parseInput(
      'validateSettingValue',
      z.never({ message: `Unknown setting ${key}` }),
      value,
    );
  }
  return parseInput('validateSettingValue', SettingsSchema.shape[key], value);
}

/**
 * Merges stored overrides (the `app_settings` rows, key → value) over the defaults and validates
 * the result. Unknown keys are rejected so a typo never silently falls back to a default.
 */
export function resolveSettings(stored: Readonly<Record<string, unknown>> = {}): PolicySettings {
  return parseInput('resolveSettings', SettingsSchema, { ...DEFAULT_SETTINGS, ...stored });
}

type SettingsShape = typeof SettingsSchema.shape;

/**
 * Builds the strict validator for the settings slice one rule needs. Zod's `pick` cannot check a
 * mask built from a generic key list, so the mask is typed over all keys and the declared return
 * type keeps the precise slice.
 */
export function settingsSlice<const K extends SettingKey>(
  ...keys: K[]
): z.ZodObject<Pick<SettingsShape, K>, z.core.$strict> {
  const mask: Partial<Record<SettingKey, true>> = Object.fromEntries(keys.map((k) => [k, true]));
  return SettingsSchema.pick(mask);
}
