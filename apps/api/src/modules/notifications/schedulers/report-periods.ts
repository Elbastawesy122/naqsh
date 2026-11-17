// N2 report periods (§12.4, ND-15, CFG-13). The backend decides when a period closes (a business
// rule with configurable day, time and business-day calendar) and writes one `report.period_closed`
// event per period (idempotency key `report.period_closed:{period}`). WF-01 hands it to WF-02, which
// reads the figures from GET /integrations/v1/reports/{period} and claims per recipient, so each
// recipient gets each period's report once.
//
// Periods (Riyadh time, UTC+3, no DST):
//  weekly-YYYY-Www   7 days ending at the weekly close (CFG-13 day + time); labelled with the ISO
//                    week of the period's first day.
//  monthly-YYYY-MM   the calendar month; closes on the first business day of the next month at the
//                    report time (CFG-04 calendar).
import { ReportPeriod } from '@naqsh/contracts';
import { type BusinessCalendar, isBusinessDay } from '@naqsh/policy';

import {
  appUrl,
  type Config,
  type Db,
  enqueueEvent,
  eventRecipientsWithRoles,
  getSettings,
  type JobDefinition,
  type Logger,
  withTransaction,
} from '../../../core/index.js';

const OFFSET_MS = 3 * 3_600_000;
const DAY_MS = 24 * 3_600_000;
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
/** A period closed longer ago than this is not reported (no backfill of history after downtime). */
export const REPORT_CATCH_UP_MS = DAY_MS;

export interface ReportSchedule {
  readonly weeklyDay: (typeof WEEKDAYS)[number];
  /** HH:MM, Riyadh. */
  readonly time: string;
  readonly calendar: BusinessCalendar;
}

export interface Period {
  readonly label: string;
  readonly from: Date;
  readonly to: Date;
  /** When the period is reported (≥ to). */
  readonly closesAt: Date;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const minutesOf = (time: string) => {
  const [h, m] = time.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
/** UTC ms of 00:00 Riyadh on the Riyadh date y-m-d (month 1-based, may overflow). */
const riyadhMidnight = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) - OFFSET_MS;
const riyadhParts = (ms: number) => {
  const local = new Date(ms + OFFSET_MS);
  return {
    y: local.getUTCFullYear(),
    m: local.getUTCMonth() + 1,
    d: local.getUTCDate(),
    wd: local.getUTCDay(),
  };
};

/** ISO-8601 week (year, week) of the Riyadh date containing `ms`. */
const isoWeek = (ms: number) => {
  const { y, m, d } = riyadhParts(ms);
  const date = new Date(Date.UTC(y, m - 1, d));
  const day = (date.getUTCDay() + 6) % 7; // Monday = 0
  date.setUTCDate(date.getUTCDate() - day + 3); // Thursday of this week
  const year = date.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week =
    1 +
    Math.round(((date.getTime() - jan4.getTime()) / DAY_MS - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return { year, week };
};

/** Monday 00:00 (Riyadh) of ISO week `week` of `year`, as UTC ms. */
const isoWeekMonday = (year: number, week: number) => {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const mondayWeek1 = Date.UTC(year, 0, 4 - ((jan4.getUTCDay() + 6) % 7));
  return mondayWeek1 + (week - 1) * 7 * DAY_MS - OFFSET_MS;
};

const firstBusinessDay = (y: number, m: number, calendar: BusinessCalendar) => {
  let day = riyadhMidnight(y, m, 1);
  while (!isBusinessDay(day, calendar)) day += DAY_MS;
  return day;
};

/** The weekly period whose close is the latest one at or before `now`. */
export const latestWeeklyPeriod = (s: ReportSchedule, now: Date): Period => {
  const target = WEEKDAYS.indexOf(s.weeklyDay);
  const { y, m, d, wd } = riyadhParts(now.getTime());
  let close = riyadhMidnight(y, m, d - ((wd - target + 7) % 7)) + minutesOf(s.time) * 60_000;
  if (close > now.getTime()) close -= 7 * DAY_MS;
  return weeklyFrom(close - 7 * DAY_MS);
};

const weeklyFrom = (fromMs: number): Period => {
  const { year, week } = isoWeek(fromMs);
  return {
    label: `weekly-${String(year)}-W${pad(week)}`,
    from: new Date(fromMs),
    to: new Date(fromMs + 7 * DAY_MS),
    closesAt: new Date(fromMs + 7 * DAY_MS),
  };
};

/** The monthly period whose close is the latest one at or before `now`. */
export const latestMonthlyPeriod = (s: ReportSchedule, now: Date): Period => {
  const { y, m } = riyadhParts(now.getTime());
  for (const back of [0, 1]) {
    const cy = m - back < 1 ? y - 1 : y;
    const cm = ((m - back - 1 + 12) % 12) + 1;
    const closesAt = firstBusinessDay(cy, cm, s.calendar) + minutesOf(s.time) * 60_000;
    if (closesAt <= now.getTime())
      return monthly(cm === 1 ? cy - 1 : cy, cm === 1 ? 12 : cm - 1, s);
  }
  // Unreachable: last month's close is always in the past.
  return monthly(y, m, s);
};

const monthly = (y: number, m: number, s: ReportSchedule): Period => {
  const from = riyadhMidnight(y, m, 1);
  const to = riyadhMidnight(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1);
  const next = riyadhParts(to);
  return {
    label: `monthly-${String(y)}-${pad(m)}`,
    from: new Date(from),
    to: new Date(to),
    closesAt: new Date(firstBusinessDay(next.y, next.m, s.calendar) + minutesOf(s.time) * 60_000),
  };
};

/** Parses a period label back into its range. Throws on an invalid label. */
export const periodFromLabel = (label: string, s: ReportSchedule): Period => {
  const valid = ReportPeriod.parse(label);
  const weekly = /^weekly-(\d{4})-W(\d{2})$/.exec(valid);
  if (weekly) {
    const monday = isoWeekMonday(Number(weekly[1]), Number(weekly[2]));
    const offset = (WEEKDAYS.indexOf(s.weeklyDay) + 6) % 7; // days after Monday
    const period = weeklyFrom(monday + offset * DAY_MS + minutesOf(s.time) * 60_000);
    if (period.label !== valid) throw new Error(`Invalid week in ${label}`);
    return period;
  }
  const [, y, m] = /^monthly-(\d{4})-(\d{2})$/.exec(valid) ?? [];
  const month = Number(m);
  if (month < 1 || month > 12) throw new Error(`Invalid month in ${label}`);
  return monthly(Number(y), month, s);
};

export const reportScheduleFrom = async (db: Db, logger?: Logger): Promise<ReportSchedule> => {
  const s = await getSettings(
    db,
    [
      'CFG-13.weekly_report_day',
      'CFG-13.weekly_report_time',
      'CFG-04.work_days',
      'CFG-04.holidays',
    ],
    logger,
  );
  return {
    weeklyDay: s['CFG-13.weekly_report_day'],
    time: s['CFG-13.weekly_report_time'],
    calendar: { workDays: s['CFG-04.work_days'], holidays: s['CFG-04.holidays'] },
  };
};

/** Writes `report.period_closed` for the latest weekly and monthly periods, once each. */
export const generatePeriodCloses = async (
  deps: { db: Db; logger: Logger; config: Pick<Config, 'APP_ORIGINS'> },
  now: Date,
): Promise<string[]> => {
  const schedule = await reportScheduleFrom(deps.db, deps.logger);
  const roles = (await getSettings(deps.db, ['CFG-13.recipients'], deps.logger))[
    'CFG-13.recipients'
  ];
  const written: string[] = [];
  for (const period of [latestWeeklyPeriod(schedule, now), latestMonthlyPeriod(schedule, now)]) {
    if (now.getTime() - period.closesAt.getTime() > REPORT_CATCH_UP_MS) continue;
    const created = await withTransaction(deps.db, async (tx) => {
      const recipients = await eventRecipientsWithRoles(tx, roles, 'report_recipient');
      if (recipients.length === 0) return false;
      const result = await enqueueEvent(tx, {
        type: 'report.period_closed',
        data: {
          period: period.label,
          snapshot_id: `${period.label}@${period.closesAt.toISOString()}`,
        },
        recipients,
        idempotencyKey: `report.period_closed:${period.label}`,
        correlationId: `job_report_${period.label}`,
        links: { primary: appUrl(deps.config.APP_ORIGINS, '/reports') },
        occurredAt: now,
      });
      return result.created;
    });
    if (created) written.push(period.label);
  }
  return written;
};

export const reportPeriodJob = (deps: {
  db: Db;
  logger: Logger;
  config: Pick<Config, 'APP_ORIGINS'>;
}): JobDefinition => ({
  name: 'notifications.report-periods',
  intervalMs: 15 * 60_000,
  run: async ({ logger }) => {
    const written = await generatePeriodCloses({ ...deps, logger }, new Date());
    if (written.length > 0) logger.info('report periods closed', { periods: written });
  },
});
