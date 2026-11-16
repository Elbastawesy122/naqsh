// Permission utilities (F2, §8.1 layer 2, D-32, D-36). The only source of permissions is the F1
// catalog (`PERMISSIONS` in @naqsh/contracts); nothing here grants anything the catalog doesn't.
// A user holding several roles gets the union of their grants (§4.1). Pure functions.
import { PERMISSIONS, type Permission, type Role, type Scope, scopeOf } from '@naqsh/contracts';

/** True when at least one of the roles holds `permission`. */
export const can = (roles: readonly Role[], permission: Permission): boolean =>
  roles.some((role) => scopeOf(role, permission) !== undefined);

/** Every distinct scope the roles hold for `permission` (empty when none). */
export const scopesFor = (roles: readonly Role[], permission: Permission): Set<Scope> => {
  const scopes = new Set<Scope>();
  for (const role of roles) {
    const scope = scopeOf(role, permission);
    if (scope) scopes.add(scope);
  }
  return scopes;
};

/** Whether the permission needs a fresh MFA re-authentication (§14.3). */
export const isStepUpPermission = (permission: Permission): boolean =>
  PERMISSIONS[permission].stepUp;
