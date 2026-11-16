// Business-day arithmetic (§12.3, CFG-04). Pure: every instant is passed in; nothing reads the clock.
//
// Business days are counted in Riyadh local time, the time zone the specification uses for every
// schedule (§12.4, §16.3 CFG-12/CFG-13). Saudi Arabia keeps UTC+03:00 all year (no daylight saving
// time), so a fixed offset is exact.
import type { Weekday } from './settings.js';

export const BUSINESS_TIME_ZONE = 'Asia/Riyadh';
const OFFSET_MS = 3 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;

const WEEKDAYS: readonly Weekday[] = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export interface BusinessCalendar {
  /** CFG-04.work_days */
  workDays: readonly Weekday[];
  /** CFG-04.holidays (Riyadh dates, YYYY-MM-DD) */
  holidays: readonly string[];
}

/** Epoch milliseconds of 00:00 Riyadh time on the local day containing `ms`. */
function localDayStart(ms: number): number {
  return Math.floor((ms + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS;
}

/** True when the Riyadh calendar day containing `ms` is a working day and not a holiday. */
export function isBusinessDay(ms: number, calendar: BusinessCalendar): boolean {
  const local = new Date(ms + OFFSET_MS);
  const dayIndex = local.getUTCDay(); // 0 = Sunday, in Riyadh time
  const date = local.toISOString().slice(0, 10);
  return (
    calendar.workDays.some((d) => WEEKDAYS.indexOf(d) === dayIndex) &&
    !calendar.holidays.includes(date)
  );
}

/**
 * The instant at which `businessDays` × 24 hours of business-day time have elapsed since `startMs`.
 * Time on non-working days and holidays does not count. Example with the defaults: a step that
 * arrives Thursday 10:00 reaches one business day on Sunday 10:00 (Friday and Saturday skipped);
 * a step that arrives on Friday starts counting at 00:00 on Sunday.
 *
 * Terminates because the settings require at least one working day and holidays are finite.
 */
export function addBusinessDays(
  startMs: number,
  businessDays: number,
  calendar: BusinessCalendar,
): number {
  if (businessDays === 0) {
    return startMs;
  }
  let remaining = businessDays * DAY_MS;
  let cursor = startMs;
  for (;;) {
    const dayEnd = localDayStart(cursor) + DAY_MS;
    if (isBusinessDay(cursor, calendar)) {
      const available = dayEnd - cursor;
      if (remaining <= available) {
        return cursor + remaining;
      }
      remaining -= available;
    }
    cursor = dayEnd;
  }
}
