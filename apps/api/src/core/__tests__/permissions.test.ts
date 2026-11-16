// Table-driven permission tests (§23.5 F2 "tabular permission tests"): every permission of the
// F1 catalog against every role. The core helpers must agree with the catalog exactly.
import {
  ENUMS,
  PERMISSION_NAMES,
  PERMISSIONS,
  type Permission,
  type Role,
  type Scope,
} from '@naqsh/contracts';

import { can, isStepUpPermission, scopesFor } from '../auth/permissions.js';

const ROLES = ENUMS.Role;
const grantOf = (permission: Permission, role: Role): Scope | undefined =>
  (PERMISSIONS[permission].grants as Partial<Record<Role, Scope>>)[role];

const table = PERMISSION_NAMES.flatMap((permission) =>
  ROLES.map((role) => [permission, role, grantOf(permission, role)] as const),
);

describe('can() and scopesFor() follow the F1 catalog for every permission and role', () => {
  it.each(table)('%s / %s → %s', (permission, role, scope) => {
    expect(can([role], permission)).toBe(scope !== undefined);
    expect([...scopesFor([role], permission)]).toEqual(scope ? [scope] : []);
  });
});

describe('several roles', () => {
  it('get the union of their grants (§4.1)', () => {
    for (const permission of PERMISSION_NAMES) {
      const expected = ROLES.some((role) => grantOf(permission, role) !== undefined);
      expect(can(ROLES, permission)).toBe(expected);
    }
  });

  it('collect every distinct scope', () => {
    expect([...scopesFor(['REQUESTER', 'PROJECT_MANAGER'], 'requests.read')].sort()).toEqual([
      'own',
      'project',
    ]);
  });

  it('grant nothing for no roles', () => {
    for (const permission of PERMISSION_NAMES) expect(can([], permission)).toBe(false);
  });
});

describe('approved access rules', () => {
  it('ADMIN never holds a financial permission (§4.4)', () => {
    const financial = PERMISSION_NAMES.filter((permission) => PERMISSIONS[permission].financial);
    expect(financial.length).toBeGreaterThan(0);
    for (const permission of financial) expect(can(['ADMIN'], permission)).toBe(false);
  });

  it('DEPUTY_CEO cannot decide the CEO step by role alone (D-19)', () => {
    expect(can(['DEPUTY_CEO'], 'approvals.decide_ceo')).toBe(false);
  });

  it('only SENIOR_MANAGEMENT decides admin requests (D-36)', () => {
    expect(ROLES.filter((role) => can([role], 'admin_requests.decide'))).toEqual([
      'SENIOR_MANAGEMENT',
    ]);
  });

  it('step-up follows the catalog flag', () => {
    for (const permission of PERMISSION_NAMES) {
      expect(isStepUpPermission(permission)).toBe(PERMISSIONS[permission].stepUp);
    }
    expect(isStepUpPermission('settings.manage')).toBe(true);
  });
});
