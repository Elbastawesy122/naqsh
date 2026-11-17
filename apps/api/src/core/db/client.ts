// Database access (F2, §16.1, T-06, §11.3). Prisma 7 with the pg driver adapter, connecting as a
// LOGIN role that is a member of the NOLOGIN group role `naqsh_app` (migration 0001). Never the
// migrator (table owner) and never a superuser: those could bypass the append-only audit log.
import { PrismaPg } from '@prisma/adapter-pg';

import { Prisma, PrismaClient } from '../../generated/prisma/client.js';

export { Prisma, PrismaClient };
export type Db = PrismaClient;
/** The client handed to a transaction callback. Audit and outbox writers require one. */
export type Tx = Prisma.TransactionClient;

/**
 * Every session runs with TimeZone=UTC. The pg adapter reads timestamptz text without honouring a
 * non-UTC session offset, so on a server whose TimeZone isn't UTC (e.g. a local dev cluster at
 * UTC+2) every DB-defaulted timestamp (now()) was read shifted by the offset (found in N1).
 * Railway's PostgreSQL defaults to UTC; pinning it makes the behaviour independent of the server.
 */
export const createDbClient = (connectionString: string): Db =>
  new PrismaClient({
    adapter: new PrismaPg({ connectionString, options: '-c TimeZone=UTC' }),
  });

export interface DatabaseRoleReport {
  readonly role: string;
  readonly superuser: boolean;
  readonly bypassRls: boolean;
  readonly memberOfApp: boolean;
  readonly ownedTables: number;
}

/** Facts about the role the API is connected as. */
export const inspectDatabaseRole = async (db: Db): Promise<DatabaseRoleReport> => {
  const rows = await db.$queryRaw<
    {
      role: string;
      superuser: boolean;
      bypass_rls: boolean;
      member_of_app: boolean;
      owned_tables: number;
    }[]
  >`
    SELECT r.rolname AS role,
           r.rolsuper AS superuser,
           r.rolbypassrls AS bypass_rls,
           EXISTS (SELECT 1 FROM pg_roles g WHERE g.rolname = 'naqsh_app'
                   AND pg_has_role(r.oid, g.oid, 'MEMBER')) AS member_of_app,
           (SELECT count(*)::int FROM pg_tables t
             WHERE t.schemaname = 'public' AND t.tableowner = r.rolname) AS owned_tables
      FROM pg_roles r
     WHERE r.rolname = current_user`;
  const row = rows[0];
  if (!row) throw new Error('Could not read the current database role');
  return {
    role: row.role,
    superuser: row.superuser,
    bypassRls: row.bypass_rls,
    memberOfApp: row.member_of_app,
    ownedTables: row.owned_tables,
  };
};

/**
 * Refuses to run the API with a privileged connection (§11.3 layer 1, T-06). Throws an Error
 * that names the problem (never the connection string).
 */
export const assertApplicationRole = (report: DatabaseRoleReport): void => {
  const problems: string[] = [];
  if (report.superuser) problems.push('is a superuser');
  if (report.bypassRls) problems.push('has BYPASSRLS');
  if (report.ownedTables > 0) problems.push(`owns ${String(report.ownedTables)} table(s)`);
  if (!report.memberOfApp) problems.push('is not a member of naqsh_app');
  if (problems.length > 0) {
    throw new Error(
      `Refusing to start: database role "${report.role}" ${problems.join(', ')}. ` +
        'Connect as a LOGIN role created IN ROLE naqsh_app (apps/api/prisma/schema/README.md).',
    );
  }
};
