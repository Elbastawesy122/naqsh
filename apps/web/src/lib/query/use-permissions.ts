'use client';

// Permissions of the signed-in user, from the F1 catalog (§17: for the experience only; the API
// enforces every permission and returns 403 regardless of what the UI shows).
import { permissionsOf, type Permission } from '@naqsh/contracts';
import { useMemo } from 'react';

import { useSession } from './use-session';

export function usePermissions() {
  const session = useSession().data;
  const roles = session?.user.roles;
  return useMemo(() => {
    const granted = new Set<Permission>(permissionsOf(roles ?? []));
    return {
      userId: session?.user.id,
      roles: roles ?? [],
      can: (permission: Permission) => granted.has(permission),
    };
  }, [roles, session?.user.id]);
}
