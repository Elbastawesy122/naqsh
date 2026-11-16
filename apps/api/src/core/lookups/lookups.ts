// Concise read endpoints for pickers (F2): GET /api/lookups/{projects,suppliers,users}. They
// return the F1 `LookupResponse` ({ items: [{ id, label }] }) and nothing else. Full records,
// filters and paging are the owning modules' (A1, A2).
import type { Db } from '../db/client.js';
import { resolveProjectScope } from '../auth/scope.js';
import type { AuthSession } from '../auth/session.js';

export interface LookupItem {
  readonly id: string;
  readonly label: string;
}

/** Upper bound per lookup; the owning modules provide search and paging. */
export const LOOKUP_LIMIT = 500;

/** ACTIVE projects within the caller's projects.read scope (§8.1 layer 3). */
export const lookupProjects = async (
  db: Db,
  session: Pick<AuthSession, 'userId' | 'roles'>,
): Promise<LookupItem[]> => {
  const scope = await resolveProjectScope(db, session, 'projects.read');
  if (!scope.granted || (!scope.allProjects && scope.projectIds.length === 0)) return [];
  const projects = await db.project.findMany({
    where: {
      status: 'ACTIVE',
      ...(scope.allProjects ? {} : { id: { in: [...scope.projectIds] } }),
    },
    select: { id: true, code: true, name: true },
    orderBy: { code: 'asc' },
    take: LOOKUP_LIMIT,
  });
  return projects.map((project) => ({
    id: project.id,
    label: `${project.code} — ${project.name}`,
  }));
};

/** ACTIVE suppliers only: the only ones a request may use (§9.1). */
export const lookupSuppliers = async (db: Db): Promise<LookupItem[]> => {
  const suppliers = await db.supplier.findMany({
    where: { status: 'ACTIVE' },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
    take: LOOKUP_LIMIT,
  });
  return suppliers.map((supplier) => ({ id: supplier.id, label: supplier.name }));
};

/** Users for admin pickers (users.manage): not pseudonymized, by name. No email (ND-26). */
export const lookupUsers = async (db: Db): Promise<LookupItem[]> => {
  const users = await db.user.findMany({
    where: { pseudonymizedAt: null },
    select: { id: true, fullName: true },
    orderBy: { fullName: 'asc' },
    take: LOOKUP_LIMIT,
  });
  return users.map((user) => ({ id: user.id, label: user.fullName }));
};
