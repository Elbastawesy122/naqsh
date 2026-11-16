// Project scope (F2, §8.1 layer 3, §14.1 IDOR row). Turns the scopes a user's roles hold for a
// permission into the set of projects they may touch. Every module repository filters by this.
//
// - all / operational: every project ('operational' = Admin's view; the owning module hides
//   financial attachments and financial reports, §8.3).
// - project: projects the user is a member of or is the primary PM of. Acting for another PM
//   through a valid delegation is added by C2 at its single hook point (§7.5), not here.
// - own: records the user created (or is a party to); the module applies that filter itself.
import type { Permission } from '@naqsh/contracts';

import type { Db, Tx } from '../db/client.js';
import { AppError } from '../errors.js';
import type { AuthSession } from './session.js';
import { scopesFor } from './permissions.js';

export type ProjectScope =
  | { readonly granted: false }
  | {
      readonly granted: true;
      /** Every project is in scope. */
      readonly allProjects: boolean;
      /** Admin's operational view without any 'all' grant (§8.2). */
      readonly operationalOnly: boolean;
      /** Projects in scope when not allProjects. */
      readonly projectIds: readonly string[];
      /** The user may also see records they own, whatever their project. */
      readonly own: boolean;
    };

/** Projects the user belongs to or manages as primary PM. */
export const projectsOfUser = async (db: Db | Tx, userId: string): Promise<string[]> => {
  const projects = await db.project.findMany({
    where: { OR: [{ members: { some: { userId } } }, { primaryPmId: userId }] },
    select: { id: true },
  });
  return projects.map((project) => project.id);
};

export const resolveProjectScope = async (
  db: Db | Tx,
  session: Pick<AuthSession, 'userId' | 'roles'>,
  permission: Permission,
): Promise<ProjectScope> => {
  const scopes = scopesFor(session.roles, permission);
  if (scopes.size === 0) return { granted: false };
  const allProjects = scopes.has('all') || scopes.has('operational');
  return {
    granted: true,
    allProjects,
    operationalOnly: scopes.has('operational') && !scopes.has('all'),
    projectIds:
      !allProjects && scopes.has('project') ? await projectsOfUser(db, session.userId) : [],
    own: scopes.has('own'),
  };
};

export const inProjectScope = (scope: ProjectScope, projectId: string): boolean =>
  scope.granted && (scope.allProjects || scope.projectIds.includes(projectId));

/** Throws FORBIDDEN unless `projectId` is within scope (records owned by the user aside). */
export const assertProjectInScope = (scope: ProjectScope, projectId: string): void => {
  if (!inProjectScope(scope, projectId)) throw new AppError('FORBIDDEN');
};
