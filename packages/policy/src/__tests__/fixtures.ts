// Synthetic test data only (ND-36). Ids are valid RFC 4122 UUIDs; times are explicit instants.
import { DEFAULT_SETTINGS } from '../settings.js';
import type { DelegationFacts } from '../delegation.js';

export const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const USERS = {
  requester: id(1),
  pm: id(2),
  backupPm: id(3),
  finance: id(4),
  ceo: id(5),
  deputyCeo: id(6),
  senior: id(7),
  other: id(8),
} as const;

export const PROJECT_X = id(101);
export const PROJECT_Y = id(102);
export const SUPPLIER_S = id(201);
export const SUPPLIER_T = id(202);

/** 2026-11-15 is a Sunday. Riyadh is UTC+03:00, so 07:00Z is 10:00 in Riyadh. */
export const SUN_10 = '2026-11-15T07:00:00.000Z';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const plus = (iso: string, ms: number): string =>
  new Date(Date.parse(iso) + ms).toISOString();

export const settings = DEFAULT_SETTINGS;

export function delegation(overrides: Partial<DelegationFacts> = {}): DelegationFacts {
  return {
    id: id(301),
    delegatorId: USERS.pm,
    delegateId: USERS.backupPm,
    authority: 'PM',
    projectIds: [PROJECT_X],
    maxAmount: null,
    status: 'APPROVED',
    startsAt: '2026-11-10T00:00:00.000Z',
    endsAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}
