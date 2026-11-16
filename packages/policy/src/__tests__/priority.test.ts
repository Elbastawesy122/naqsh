import { PolicyInputError } from '../errors.js';
import { comparePriority, DECLINED_PRIORITY, sortByPriority } from '../priority.js';

describe('priority ordering (§6.4, D-12)', () => {
  it.each([
    ['URGENT', 'NORMAL', -1],
    ['NORMAL', 'LOW', -1],
    ['URGENT', 'LOW', -2],
    ['LOW', 'URGENT', 2],
    ['NORMAL', 'NORMAL', 0],
  ] as const)('compare(%s, %s) = %i', (a, b, expected) => {
    expect(comparePriority(a, b)).toBe(expected);
  });

  it('sorts inboxes URGENT → NORMAL → LOW, then oldest waiting first, ties stable', () => {
    const items = [
      { key: 'low', priority: 'LOW' as const, waitingSince: '2026-11-01T00:00:00.000Z' },
      { key: 'normal-new', priority: 'NORMAL' as const, waitingSince: '2026-11-10T00:00:00.000Z' },
      { key: 'urgent', priority: 'URGENT' as const, waitingSince: '2026-11-12T00:00:00.000Z' },
      { key: 'normal-old', priority: 'NORMAL' as const, waitingSince: '2026-11-02T00:00:00.000Z' },
      {
        key: 'normal-old-2',
        priority: 'NORMAL' as const,
        waitingSince: '2026-11-02T00:00:00.000Z',
      },
    ];
    const snapshot = JSON.stringify(items);
    expect(sortByPriority(items).map((i) => i.key)).toEqual([
      'urgent',
      'normal-old',
      'normal-old-2',
      'normal-new',
      'low',
    ]);
    expect(JSON.stringify(items)).toBe(snapshot);
  });

  it('returns a declined proposal to NORMAL', () => {
    expect(DECLINED_PRIORITY).toBe('NORMAL');
  });

  it('rejects unknown priorities', () => {
    expect(() => comparePriority('HIGH' as never, 'LOW')).toThrow(PolicyInputError);
    expect(() =>
      sortByPriority([{ priority: 'HIGH' as never, waitingSince: '2026-11-01T00:00:00.000Z' }]),
    ).toThrow(PolicyInputError);
  });
});
