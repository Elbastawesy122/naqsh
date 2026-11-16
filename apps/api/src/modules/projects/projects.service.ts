// Projects and departments (A2, §9.2; D-25, D-26, EX-05, EX-06).
//
// - Admin creates, renames and archives projects (archiving refused while requests are pending),
//   manages members (requesters) and the department reference list. Never a deletion (D-25).
// - Senior Management alone assigns the primary and backup PM (step-up, D-26); both must be
//   different ACTIVE holders of PROJECT_MANAGER. The backup approves only through a delegation (C2).
// - Reactivation goes through an admin request (A1, maker-checker).
// - Every change is audited in the same transaction; affected people are notified in-app.
import type {
  AddProjectMemberRequest,
  AssignProjectManagersRequest,
  CreateDepartmentRequest,
  CreateProjectRequest,
  ProjectDto,
  UpdateDepartmentRequest,
} from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  assertProjectInScope,
  type AuthSession,
  type Db,
  type Tx,
  notifyUsers,
  resolveProjectScope,
  withTransaction,
  writeAudit,
} from '../../core/index.js';

type ProjectRow = Awaited<ReturnType<Db['project']['findUniqueOrThrow']>>;

export const toProjectDto = (row: ProjectRow): z.input<typeof ProjectDto> => ({
  id: row.id,
  code: row.code,
  name: row.name,
  status: row.status,
  primaryPmId: row.primaryPmId,
  backupPmId: row.backupPmId,
  createdAt: row.createdAt.toISOString(),
});

const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';

export interface ProjectListQuery {
  page: number;
  pageSize: number;
  q?: string | undefined;
  status?: 'ACTIVE' | 'ARCHIVED' | undefined;
}

export const listProjects = async (db: Db, actor: AuthSession, query: ProjectListQuery) => {
  const scope = await resolveProjectScope(db, actor, 'projects.read');
  if (!scope.granted) throw new AppError('FORBIDDEN');
  const search = query.q?.trim();
  const where = {
    ...(scope.allProjects ? {} : { id: { in: [...scope.projectIds] } }),
    ...(query.status ? { status: query.status } : {}),
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { code: { contains: search.toUpperCase() } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    db.project.count({ where }),
    db.project.findMany({
      where,
      orderBy: [{ status: 'asc' }, { code: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return { items: rows.map(toProjectDto), page: query.page, pageSize: query.pageSize, total };
};

export const getProject = async (db: Db, actor: AuthSession, projectId: string) => {
  const project = await db.project.findUnique({ where: { id: projectId } });
  // Same answer for "missing" and "out of scope": no probing of other projects (IDOR, §14.1).
  if (!project) throw new AppError('NOT_FOUND');
  const scope = await resolveProjectScope(db, actor, 'projects.read');
  try {
    assertProjectInScope(scope, projectId);
  } catch {
    throw new AppError('NOT_FOUND');
  }
  const members = await db.projectMember.findMany({
    where: { projectId },
    include: { user: { select: { id: true, fullName: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return {
    ...toProjectDto(project),
    members: members.map((member) => ({ userId: member.user.id, fullName: member.user.fullName })),
  };
};

export const createProject = async (
  db: Db,
  actor: AuthSession,
  input: z.output<typeof CreateProjectRequest>,
  correlationId: string,
  now: Date,
) => {
  try {
    return await withTransaction(db, async (tx) => {
      const project = await tx.project.create({
        data: { code: input.code, name: input.name, createdAt: now },
      });
      await writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: actor.userId },
        action: 'project.created',
        entityType: 'project',
        entityId: project.id,
        changes: { code: project.code, name: project.name },
        correlationId,
        occurredAt: now,
      });
      return toProjectDto(project);
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw new AppError('STATE_CONFLICT', 'The project code is already used.');
    throw error;
  }
};

export const renameProject = async (
  db: Db,
  actor: AuthSession,
  projectId: string,
  name: string,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const project = await tx.project.findUnique({ where: { id: projectId } });
    if (!project) throw new AppError('NOT_FOUND');
    const updated = await tx.project.update({ where: { id: projectId }, data: { name } });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'project.renamed',
      entityType: 'project',
      entityId: projectId,
      changes: { name: { from: project.name, to: name } },
      correlationId,
      occurredAt: now,
    });
    return toProjectDto(updated);
  });

/** Archive (D-25): refused while any request of the project is waiting for approval. */
export const archiveProject = async (
  db: Db,
  actor: AuthSession,
  projectId: string,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
    if (locked.length === 0) throw new AppError('NOT_FOUND');
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
    if (project.status === 'ARCHIVED') throw new AppError('STATE_CONFLICT');
    const pending = await tx.purchaseRequest.count({
      where: { projectId, status: 'PENDING_APPROVAL' },
    });
    if (pending > 0) {
      throw new AppError(
        'RULE_VIOLATION',
        'The project has requests waiting for approval and cannot be archived.',
      );
    }
    const updated = await tx.project.update({
      where: { id: projectId },
      data: { status: 'ARCHIVED', archivedAt: now },
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'project.archived',
      entityType: 'project',
      entityId: projectId,
      changes: { status: { from: 'ACTIVE', to: 'ARCHIVED' } },
      correlationId,
      occurredAt: now,
    });
    return toProjectDto(updated);
  });

const assertProjectManager = async (db: Db | Tx, userId: string) => {
  const user = await db.user.findUnique({
    where: { id: userId },
    include: { roles: { select: { role: true } } },
  });
  if (!user) throw new AppError('NOT_FOUND');
  if (user.status !== 'ACTIVE' || !user.roles.some((row) => row.role === 'PROJECT_MANAGER')) {
    throw new AppError('RULE_VIOLATION', 'Project managers must be active holders of the PM role.');
  }
  return user;
};

export const assignManagers = async (
  db: Db,
  actor: AuthSession,
  projectId: string,
  input: z.output<typeof AssignProjectManagersRequest>,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const project = await tx.project.findUnique({ where: { id: projectId } });
    if (!project) throw new AppError('NOT_FOUND');
    if (project.status !== 'ACTIVE') throw new AppError('STATE_CONFLICT');
    await assertProjectManager(tx, input.primaryPmId);
    await assertProjectManager(tx, input.backupPmId);
    const updated = await tx.project.update({
      where: { id: projectId },
      data: { primaryPmId: input.primaryPmId, backupPmId: input.backupPmId },
    });
    await notifyUsers(tx, [input.primaryPmId], {
      type: 'project.managers_assigned',
      title: `عُيّنت مديرًا أساسيًا لمشروع ${project.name}`,
      link: `/projects/${projectId}`,
      now,
    });
    await notifyUsers(tx, [input.backupPmId], {
      type: 'project.managers_assigned',
      title: `عُيّنت مديرًا بديلًا لمشروع ${project.name} (تعتمد فقط بتفويض ساري)`,
      link: `/projects/${projectId}`,
      now,
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'project.managers_assigned',
      entityType: 'project',
      entityId: projectId,
      changes: {
        primaryPmId: { from: project.primaryPmId, to: input.primaryPmId },
        backupPmId: { from: project.backupPmId, to: input.backupPmId },
      },
      correlationId,
      occurredAt: now,
    });
    return toProjectDto(updated);
  });

export const addMember = async (
  db: Db,
  actor: AuthSession,
  projectId: string,
  input: z.output<typeof AddProjectMemberRequest>,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const project = await tx.project.findUnique({ where: { id: projectId } });
    if (!project) throw new AppError('NOT_FOUND');
    if (project.status !== 'ACTIVE') throw new AppError('STATE_CONFLICT');
    const user = await tx.user.findUnique({
      where: { id: input.userId },
      include: { roles: { select: { role: true } } },
    });
    if (!user) throw new AppError('NOT_FOUND');
    if (user.status === 'DISABLED') throw new AppError('STATE_CONFLICT');
    if (!user.roles.some((row) => row.role === 'REQUESTER' || row.role === 'PROJECT_MANAGER')) {
      throw new AppError('RULE_VIOLATION', 'Only requesters and project managers can be members.');
    }
    const existing = await tx.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: input.userId } },
    });
    if (existing) throw new AppError('STATE_CONFLICT', 'The user is already a member.');
    await tx.projectMember.create({ data: { projectId, userId: input.userId, createdAt: now } });
    await notifyUsers(tx, [input.userId], {
      type: 'project.member_added',
      title: `أُضفت إلى مشروع ${project.name}`,
      link: `/projects/${projectId}`,
      now,
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'project.member_added',
      entityType: 'project',
      entityId: projectId,
      changes: { userId: input.userId },
      correlationId,
      occurredAt: now,
    });
  });

export const removeMember = async (
  db: Db,
  actor: AuthSession,
  projectId: string,
  userId: string,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const removed = await tx.projectMember.deleteMany({ where: { projectId, userId } });
    if (removed.count === 0) throw new AppError('NOT_FOUND');
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'project.member_removed',
      entityType: 'project',
      entityId: projectId,
      changes: { userId },
      correlationId,
      occurredAt: now,
    });
  });

// ------------------------------------------------------------------------------------------------
// Departments (EX-05 reference list)
// ------------------------------------------------------------------------------------------------

type DepartmentRow = Awaited<ReturnType<Db['department']['findUniqueOrThrow']>>;
const toDepartmentDto = (row: DepartmentRow) => ({
  id: row.id,
  name: row.name,
  isActive: row.isActive,
});

export const listDepartments = async (db: Db) =>
  (await db.department.findMany({ orderBy: [{ isActive: 'desc' }, { name: 'asc' }] })).map(
    toDepartmentDto,
  );

export const createDepartment = async (
  db: Db,
  actor: AuthSession,
  input: z.output<typeof CreateDepartmentRequest>,
  correlationId: string,
  now: Date,
) => {
  try {
    return await withTransaction(db, async (tx) => {
      const department = await tx.department.create({ data: { name: input.name, createdAt: now } });
      await writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: actor.userId },
        action: 'department.created',
        entityType: 'department',
        entityId: department.id,
        changes: { name: department.name },
        correlationId,
        occurredAt: now,
      });
      return toDepartmentDto(department);
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw new AppError('STATE_CONFLICT', 'The department already exists.');
    throw error;
  }
};

export const updateDepartment = async (
  db: Db,
  actor: AuthSession,
  departmentId: string,
  input: z.output<typeof UpdateDepartmentRequest>,
  correlationId: string,
  now: Date,
) => {
  try {
    return await withTransaction(db, async (tx) => {
      const current = await tx.department.findUnique({ where: { id: departmentId } });
      if (!current) throw new AppError('NOT_FOUND');
      const updated = await tx.department.update({
        where: { id: departmentId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      await writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: actor.userId },
        action: 'department.updated',
        entityType: 'department',
        entityId: departmentId,
        changes: {
          ...(input.name !== undefined ? { name: { from: current.name, to: input.name } } : {}),
          ...(input.isActive !== undefined
            ? { isActive: { from: current.isActive, to: input.isActive } }
            : {}),
        },
        correlationId,
        occurredAt: now,
      });
      return toDepartmentDto(updated);
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw new AppError('STATE_CONFLICT', 'The department already exists.');
    throw error;
  }
};

/** Picker for Senior Management (D-26): ACTIVE users holding PROJECT_MANAGER, id and name only. */
export const lookupProjectManagers = async (db: Db) =>
  (
    await db.user.findMany({
      where: { status: 'ACTIVE', roles: { some: { role: 'PROJECT_MANAGER' } } },
      select: { id: true, fullName: true },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      take: 500,
    })
  ).map((user) => ({ id: user.id, label: user.fullName }));
