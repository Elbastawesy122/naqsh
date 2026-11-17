// N2 period math (§12.4, CFG-13): Riyadh time, weekly close on CFG-13 day+time, monthly close on the
// first business day. Every label must round-trip through periodFromLabel.
import {
  latestMonthlyPeriod,
  latestWeeklyPeriod,
  periodFromLabel,
  type ReportSchedule,
} from '../schedulers/report-periods.js';

const schedule: ReportSchedule = {
  weeklyDay: 'SUN',
  time: '08:00',
  calendar: { workDays: ['SUN', 'MON', 'TUE', 'WED', 'THU'], holidays: [] },
};
// 2026-11-15 is a Sunday. 08:00 Riyadh = 05:00Z.
const at = (iso: string) => new Date(iso);

describe('weekly periods', () => {
  it('closes on Sunday 08:00 Riyadh and covers the previous 7 days', () => {
    const p = latestWeeklyPeriod(schedule, at('2026-11-15T05:00:00Z'));
    expect(p.from.toISOString()).toBe('2026-11-08T05:00:00.000Z');
    expect(p.to.toISOString()).toBe('2026-11-15T05:00:00.000Z');
    expect(p.label).toBe('weekly-2026-W45'); // Sunday 2026-11-08 is in ISO week 45
  });

  it('a minute before the close still returns the previous week', () => {
    const p = latestWeeklyPeriod(schedule, at('2026-11-15T04:59:00Z'));
    expect(p.to.toISOString()).toBe('2026-11-08T05:00:00.000Z');
  });

  it.each([
    '2026-01-04T06:00:00Z',
    '2026-03-01T06:00:00Z',
    '2026-11-17T12:00:00Z',
    '2026-12-31T20:00:00Z',
    '2027-01-03T06:00:00Z',
  ])('round-trips the label at %s', (now) => {
    const p = latestWeeklyPeriod(schedule, at(now));
    const back = periodFromLabel(p.label, schedule);
    expect(back.from.toISOString()).toBe(p.from.toISOString());
    expect(back.to.toISOString()).toBe(p.to.toISOString());
  });

  it('works for another report day', () => {
    const wed = { ...schedule, weeklyDay: 'WED' as const };
    const p = latestWeeklyPeriod(wed, at('2026-11-18T06:00:00Z')); // Wed 09:00 Riyadh
    expect(p.to.toISOString()).toBe('2026-11-18T05:00:00.000Z');
    expect(periodFromLabel(p.label, wed).to.toISOString()).toBe(p.to.toISOString());
  });
});

describe('monthly periods', () => {
  it('closes October on the first business day of November at 08:00', () => {
    // 2026-11-01 is a Sunday (a working day) → closes 2026-11-01 08:00 Riyadh.
    const p = latestMonthlyPeriod(schedule, at('2026-11-01T05:00:00Z'));
    expect(p.label).toBe('monthly-2026-10');
    expect(p.from.toISOString()).toBe('2026-09-30T21:00:00.000Z'); // Oct 1 00:00 Riyadh
    expect(p.to.toISOString()).toBe('2026-10-31T21:00:00.000Z');
    expect(p.closesAt.toISOString()).toBe('2026-11-01T05:00:00.000Z');
  });

  it('skips weekends and holidays for the close', () => {
    // 2026-08-01 is a Saturday → first business day is Sunday 2026-08-02; make it a holiday too.
    const s = { ...schedule, calendar: { ...schedule.calendar, holidays: ['2026-08-02'] } };
    const before = latestMonthlyPeriod(s, at('2026-08-02T12:00:00Z'));
    expect(before.label).toBe('monthly-2026-06');
    const after = latestMonthlyPeriod(s, at('2026-08-03T05:00:00Z'));
    expect(after.label).toBe('monthly-2026-07');
  });

  it('handles the year boundary and round-trips', () => {
    const p = latestMonthlyPeriod(schedule, at('2027-01-05T12:00:00Z'));
    expect(p.label).toBe('monthly-2026-12');
    expect(periodFromLabel(p.label, schedule).to.toISOString()).toBe(p.to.toISOString());
  });
});

describe('invalid labels', () => {
  it.each(['weekly-2026-W99', 'monthly-2026-13', 'daily-2026-01-01', ''])('rejects %p', (label) => {
    expect(() => periodFromLabel(label, schedule)).toThrow();
  });
});
