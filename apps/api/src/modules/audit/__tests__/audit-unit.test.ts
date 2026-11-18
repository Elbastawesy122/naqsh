// D1 unit tests: scenario 18 over the whole API catalog (the Auditor holds no permission on any
// state-changing endpoint besides its own audit actions), and CSV-injection-safe export cells.
import { API_CATALOG, permissionsOf } from '@naqsh/contracts';

import { csvCell } from '../index.js';

describe('scenario 18: the Auditor changes nothing', () => {
  const auditor = new Set(permissionsOf(['AUDITOR']));
  const mutating = API_CATALOG.filter((e) => e.method !== 'GET');

  // The only Auditor writes: its own audit actions, and append-only review notes on historical
  // data, which §8.2 grants it ('read and review notes'); notes never edit a record.
  it('holds no permission on a state-changing endpoint except its audit actions and legacy notes', () => {
    const reachable = mutating
      .filter((e) => e.access.kind === 'permission' && auditor.has(e.access.permission))
      .map((e) => `${e.method} ${e.path}`);
    expect(reachable.sort()).toEqual([
      'POST /api/audit-logs/export',
      'POST /api/audit-logs/verify',
      'POST /api/legacy/requests/{legacyRequestId}/notes',
      // OD-6 (approved 2026-11-18): reviewing records due for disposal and the legal hold. They
      // record a review decision and never change the business record itself.
      'POST /api/retention-reviews/{reviewId}/legal-hold',
      'POST /api/retention-reviews/{reviewId}/review',
    ]);
  });

  it('session-level writes are self-service only (re-auth, logout, own notifications)', () => {
    const sessionWrites = mutating
      .filter((e) => e.access.kind === 'session')
      .map((e) => `${e.method} ${e.path}`);
    expect(sessionWrites.sort()).toEqual([
      // AG3: a read-only question about the caller's own requests (nothing stored).
      'POST /api/ai/assistant/ask',
      // AI1: a read-only assistant token for the caller (refused while ASSIST is unavailable).
      'POST /api/ai/assistant/token',
      // AG1: marks a suggestion useful or not; applies nothing, and the service refuses the Auditor.
      'POST /api/ai/suggestions/{suggestionId}/decision',
      'POST /api/auth/logout',
      'POST /api/auth/reauth',
      'POST /api/notifications/{notificationId}/read',
    ]);
  });
});

describe('export cells', () => {
  it('quotes separators and neutralises spreadsheet formulas', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('مورد')).toBe('مورد');
  });
});
