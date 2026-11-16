// Setting catalog used by the F2 settings infrastructure (§16.3). F2 owns the mechanism: reading
// app_settings with a fallback to the reviewed default, validating every change against the key's
// schema, and auditing it (settings.service.ts). It does NOT own the catalog of values.
//
// Ownership (§23.2, and the F1 contract note on `SettingKey`): the default setting values belong
// to F5 (`packages/policy`). F5 had not merged when F2 was built, so this file holds only the
// interim entries that F2 code itself consumes: CFG-09, read by the session guard (idle limit and
// step-up window). Key names and defaults follow F5's catalog and §16.3 literally, so nothing here
// contradicts F5. When F5 merges, this file is replaced by an adapter over F5's catalog
// (`SettingsSchema` / `DEFAULT_SETTINGS`) in a small shared-file PR, and every other CFG key then
// becomes readable and editable through the same service and endpoints with no other change.
//
// Never settings: CFG-01 (the policy version is code, F5), CFG-14 (AI switches, AI1's
// ai_settings), and the matrix thresholds 10,000 / 50,000 SAR (part of the policy version, §16.3).
import { z } from 'zod';

const positiveInt = () => z.number().int().min(1);

interface SettingDefinition<S extends z.ZodType = z.ZodType> {
  readonly schema: S;
  readonly default: z.output<S>;
  readonly description: string;
}

const define = <S extends z.ZodType>(
  schema: S,
  defaultValue: z.output<S>,
  description: string,
): SettingDefinition<S> => ({ schema, default: defaultValue, description });

export const SETTINGS = {
  'CFG-09.inactivity_minutes': define(positiveInt(), 30, 'Session inactivity limit (minutes)'),
  'CFG-09.absolute_session_hours': define(positiveInt(), 8, 'Absolute session lifetime (hours)'),
  'CFG-09.reauth_window_minutes': define(
    positiveInt(),
    10,
    'Re-authentication window for sensitive operations (minutes)',
  ),
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.output<(typeof SETTINGS)[K]['schema']>;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

export const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS, key);
