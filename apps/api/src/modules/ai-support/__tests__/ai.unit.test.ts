// AI1 budget controller (pure parts): decision order, exact USD comparison, Riyadh periods.
import { type AvailabilityInput, periodStarts, unavailableReason, usdUnits } from '../index.js';

const open: AvailabilityInput = {
  released: true,
  enabled: true,
  monthlyCostCapUsd: '10',
  dailyRunCap: 5,
  monthlyRunCap: 50,
  runsToday: 0,
  runsThisMonth: 0,
  costThisMonthUsd: '0',
};

describe('unavailableReason (first failing check wins)', () => {
  it('allows a released, enabled, capped capability under every cap', () => {
    expect(unavailableReason(open)).toBeNull();
  });

  it.each<[Partial<AvailabilityInput>, string]>([
    [{ released: false, enabled: false, monthlyCostCapUsd: null }, 'NOT_RELEASED'],
    [{ enabled: false, monthlyCostCapUsd: null }, 'DISABLED'],
    [{ monthlyCostCapUsd: null }, 'COST_CAP_UNSET'],
    [{ runsToday: 5, runsThisMonth: 50 }, 'DAILY_RUN_CAP_REACHED'],
    [{ runsThisMonth: 50 }, 'MONTHLY_RUN_CAP_REACHED'],
    [{ costThisMonthUsd: '10' }, 'MONTHLY_COST_CAP_REACHED'],
    [{ costThisMonthUsd: '10.0001' }, 'MONTHLY_COST_CAP_REACHED'],
    [{ dailyRunCap: 0 }, 'DAILY_RUN_CAP_REACHED'],
  ])('%j -> %s', (change, reason) => {
    expect(unavailableReason({ ...open, ...change })).toBe(reason);
  });

  it('still allows a run just under the cost cap', () => {
    expect(unavailableReason({ ...open, costThisMonthUsd: '9.9999' })).toBeNull();
  });
});

describe('usdUnits (exact, ten-thousandths)', () => {
  it.each([
    ['0', 0n],
    ['1', 10_000n],
    ['0.5', 5_000n],
    ['12.3456', 123_456n],
    ['99999999.9999', 999_999_999_999n],
  ])('%s -> %s', (text, units) => {
    expect(usdUnits(text)).toBe(units);
  });
});

describe('periodStarts (Riyadh calendar day and month, UTC+3)', () => {
  it('22:30 UTC on 30 Nov is 01:30 on 1 Dec in Riyadh: a new day and month', () => {
    const { dayStart, monthStart } = periodStarts(new Date('2026-11-30T22:30:00Z'));
    expect(dayStart.toISOString()).toBe('2026-11-30T21:00:00.000Z');
    expect(monthStart.toISOString()).toBe('2026-11-30T21:00:00.000Z');
  });

  it('mid-month', () => {
    const { dayStart, monthStart } = periodStarts(new Date('2026-11-18T10:00:00Z'));
    expect(dayStart.toISOString()).toBe('2026-11-17T21:00:00.000Z');
    expect(monthStart.toISOString()).toBe('2026-10-31T21:00:00.000Z');
  });
});
