import { addBusinessDays, isBusinessDay, type BusinessCalendar } from '../calendar.js';
import { PolicyInputError } from '../errors.js';
import {
  evaluateDelegationExpiry,
  evaluateStepFollowUp,
  type StepFollowUpInput,
} from '../follow-up.js';
import { DAY, delegation, HOUR, plus, settings, SUN_10 } from './fixtures.js';

const calendar: BusinessCalendar = { workDays: settings['CFG-04.work_days'], holidays: [] };
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();

describe('business calendar (CFG-04, Riyadh time)', () => {
  it.each([
    ['2026-11-15T07:00:00.000Z', true], // Sunday 10:00
    ['2026-11-19T20:59:59.999Z', true], // Thursday 23:59:59.999 Riyadh
    ['2026-11-19T21:00:00.000Z', false], // Friday 00:00 Riyadh, still Thursday in UTC
    ['2026-11-21T20:59:59.999Z', false], // Saturday 23:59 Riyadh
    ['2026-11-21T21:00:00.000Z', true], // Sunday 00:00 Riyadh
  ])('%s is a business day: %s', (instant, expected) => {
    expect(isBusinessDay(at(instant), calendar)).toBe(expected);
  });

  it('treats configured holidays as non-working days', () => {
    expect(isBusinessDay(at(SUN_10), { ...calendar, holidays: ['2026-11-15'] })).toBe(false);
  });

  it.each([
    ['Sunday 10:00 + 2', SUN_10, 2, '2026-11-17T07:00:00.000Z'],
    [
      'Thursday 10:00 + 1 skips the weekend',
      '2026-11-19T07:00:00.000Z',
      1,
      '2026-11-22T07:00:00.000Z',
    ],
    ['Thursday 10:00 + 2', '2026-11-19T07:00:00.000Z', 2, '2026-11-23T07:00:00.000Z'],
    [
      'Friday 15:00 + 2 starts on Sunday 00:00',
      '2026-11-20T12:00:00.000Z',
      2,
      '2026-11-23T21:00:00.000Z',
    ],
    [
      'Friday 00:30 Riyadh (Thursday in UTC) + 2',
      '2026-11-19T21:30:00.000Z',
      2,
      '2026-11-23T21:00:00.000Z',
    ],
    [
      'Sunday 00:00 + 1 ends exactly at midnight',
      '2026-11-14T21:00:00.000Z',
      1,
      '2026-11-15T21:00:00.000Z',
    ],
    [
      'zero business days is the start itself',
      '2026-11-20T12:00:00.000Z',
      0,
      '2026-11-20T12:00:00.000Z',
    ],
  ])('%s', (_label, start, days, expected) => {
    expect(iso(addBusinessDays(at(start), days, calendar))).toBe(expected);
  });

  it('skips holidays', () => {
    expect(iso(addBusinessDays(at(SUN_10), 2, { ...calendar, holidays: ['2026-11-16'] }))).toBe(
      '2026-11-18T07:00:00.000Z',
    );
  });

  it('honours a different working week', () => {
    const allWeek: BusinessCalendar = {
      workDays: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
      holidays: [],
    };
    expect(iso(addBusinessDays(at('2026-11-19T07:00:00.000Z'), 1, allWeek))).toBe(
      '2026-11-20T07:00:00.000Z',
    );
  });
});

const followUpSettings = {
  'CFG-04.overdue_business_days': 2,
  'CFG-04.work_days': settings['CFG-04.work_days'],
  'CFG-04.holidays': [],
  'CFG-05.reminder_interval_business_days': 1,
  'CFG-05.reminders_before_escalation': 2,
  'CFG-06': 'SENIOR_MANAGEMENT',
} satisfies StepFollowUpInput['settings'];

const step = (overrides: Partial<StepFollowUpInput> = {}) =>
  evaluateStepFollowUp({
    stepStatus: 'PENDING',
    assignedAt: SUN_10,
    remindersSent: 0,
    escalated: false,
    now: SUN_10,
    settings: followUpSettings,
    ...overrides,
  });

const OVERDUE = '2026-11-17T07:00:00.000Z'; // Tuesday 10:00
const REMINDER_2 = '2026-11-18T07:00:00.000Z'; // Wednesday 10:00
const ESCALATION = '2026-11-19T07:00:00.000Z'; // Thursday 10:00

describe('evaluateStepFollowUp (§12.3, ND-14)', () => {
  it('is not overdue before two business days', () => {
    expect(step({ now: plus(OVERDUE, -1) })).toEqual({
      applicable: true,
      overdue: false,
      overdueAt: OVERDUE,
      nextReminder: { reminderNo: 1, dueAt: OVERDUE },
      reminderDue: false,
      escalationDueAt: ESCALATION,
      escalationDue: false,
      escalationRecipientRole: 'SENIOR_MANAGEMENT',
      waitingHours: expect.closeTo(48, 6) as number,
    });
  });

  it('becomes overdue, and due for reminder 1, exactly two business days after arrival', () => {
    expect(step({ now: OVERDUE })).toMatchObject({
      overdue: true,
      reminderDue: true,
      nextReminder: { reminderNo: 1 },
    });
  });

  it('spaces reminders by one business day', () => {
    expect(step({ remindersSent: 1, now: plus(REMINDER_2, -1) })).toMatchObject({
      reminderDue: false,
      nextReminder: { reminderNo: 2, dueAt: REMINDER_2 },
    });
    expect(step({ remindersSent: 1, now: REMINDER_2 }).reminderDue).toBe(true);
  });

  it('escalates once, after two reminders without a decision, one interval after the second', () => {
    expect(step({ remindersSent: 2, now: plus(ESCALATION, -1) }).escalationDue).toBe(false);
    expect(step({ remindersSent: 2, now: ESCALATION })).toMatchObject({
      escalationDue: true,
      reminderDue: true,
      nextReminder: { reminderNo: 3 },
    });
    expect(step({ remindersSent: 1, now: plus(ESCALATION, DAY) }).escalationDue).toBe(false);
    expect(
      step({ remindersSent: 3, escalated: true, now: plus(ESCALATION, 7 * DAY) }),
    ).toMatchObject({ escalationDue: false, reminderDue: true });
  });

  it.each(['WAITING', 'APPROVED', 'REJECTED', 'CLOSED'] as const)(
    'never fires for a %s step',
    (stepStatus) => {
      expect(step({ stepStatus, remindersSent: 2, now: plus(ESCALATION, DAY) })).toMatchObject({
        applicable: false,
        overdue: false,
        reminderDue: false,
        escalationDue: false,
      });
    },
  );

  it('counts business days across the weekend', () => {
    expect(step({ assignedAt: '2026-11-19T07:00:00.000Z' }).overdueAt).toBe(
      '2026-11-23T07:00:00.000Z',
    );
  });

  it('uses every configured value', () => {
    const result = step({
      settings: {
        ...followUpSettings,
        'CFG-04.overdue_business_days': 3,
        'CFG-04.holidays': ['2026-11-17'],
        'CFG-05.reminder_interval_business_days': 2,
        'CFG-05.reminders_before_escalation': 1,
        'CFG-06': 'CEO',
      },
    });
    // Sun 10:00 + 3 business days skipping Tuesday → Thursday 10:00; + 2 → next Monday 10:00.
    expect(result).toMatchObject({
      overdueAt: '2026-11-19T07:00:00.000Z',
      escalationDueAt: '2026-11-23T07:00:00.000Z',
      escalationRecipientRole: 'CEO',
    });
  });

  it('has no priority input: priority never changes the durations (D-12, ND-40)', () => {
    expect(() => step({ priority: 'URGENT' } as never)).toThrow(PolicyInputError);
  });

  it('reports zero waiting hours for a clock before the arrival', () => {
    expect(step({ now: plus(SUN_10, -HOUR) }).waitingHours).toBe(0);
  });

  it('rejects malformed input', () => {
    expect(() => step({ remindersSent: -1 })).toThrow(PolicyInputError);
    expect(() => step({ settings: { ...followUpSettings, 'CFG-04.work_days': [] } })).toThrow(
      PolicyInputError,
    );
  });
});

describe('evaluateDelegationExpiry (§7.5, CFG-07)', () => {
  const d = delegation({ endsAt: '2026-11-20T07:00:00.000Z' });
  const warningAt = '2026-11-18T07:00:00.000Z';
  const expiry = (now: string, overrides: Record<string, unknown> = {}) =>
    evaluateDelegationExpiry({
      delegation: d,
      warningSent: false,
      expiredNoticeSent: false,
      now,
      settings: { 'CFG-07.expiry_warning_hours': 48 },
      ...overrides,
    });

  it.each([
    [plus(warningAt, -1), false, false],
    [warningAt, true, false],
    [plus('2026-11-20T07:00:00.000Z', -1), true, false],
    ['2026-11-20T07:00:00.000Z', false, true],
  ])('at %s: expiring soon %s, expired %s', (now, soon, expired) => {
    expect(expiry(now)).toEqual({ warningAt, expiringSoonDue: soon, expiredDue: expired });
  });

  it('does not repeat notices already sent', () => {
    expect(expiry(warningAt, { warningSent: true }).expiringSoonDue).toBe(false);
    expect(expiry('2026-11-21T00:00:00.000Z', { expiredNoticeSent: true }).expiredDue).toBe(false);
  });

  it.each(['PENDING', 'REJECTED', 'ENDED_EARLY'] as const)(
    'sends nothing for a %s delegation',
    (status) => {
      expect(expiry('2026-11-21T00:00:00.000Z', { delegation: { ...d, status } })).toMatchObject({
        expiringSoonDue: false,
        expiredDue: false,
      });
    },
  );

  it('reads the warning period from CFG-07', () => {
    expect(expiry(warningAt, { settings: { 'CFG-07.expiry_warning_hours': 24 } })).toMatchObject({
      warningAt: '2026-11-19T07:00:00.000Z',
      expiringSoonDue: false,
    });
  });

  it('rejects malformed input', () => {
    expect(() => expiry('soon')).toThrow(PolicyInputError);
  });
});
