// Users, roles and governance (A1, §4.2–§4.4, §8.2, D-36, ND-10, ND-21).
//
// - Admin invites, disables (revoking every session at once) and re-enables users, and assigns or
//   removes the REGULAR roles only (REQUESTER, PROJECT_MANAGER).
// - Sensitive roles are granted only through an admin request that a Senior Management member
//   who is neither the requester nor the beneficiary approves (maker-checker, core admin-requests).
// - Nobody changes their own roles or status, or issues an access link for themselves.
// - Every change is audited in the same transaction and notified in-app.
// - Sensitive-role REVOCATION is not implemented: the owner deferred its policy (domain-contracts
//   §4 item 5, OD-5 in docs/execution-tracker.md). Disabling the user is the available control.
import {
  type AdminRequestDto,
  type CreateAdminRequest,
  type InviteUserRequest,
  REGULAR_ROLES,
  type Role,
  SENSITIVE_ROLES,
  type UserSummary,
} from '@naqsh/contracts';
import type { z } from 'zod';

import {
  activeUsersWithRoles,
  AppError,
  type AuthSession,
  createAdminRequest,
  decideAdminRequest,
  type Db,
  notifyUsers,
  type Tx,
  withTransaction,
  writeAudit,
} from '../../core/index.js';
import { issueInvitation, revokeUserSessions, type AuthServiceDeps } from './auth.service.js';
import { templates } from './mail.js';

export const ROLE_LABELS_AR: Readonly<Record<Role, string>> = {
  REQUESTER: 'مقدم طلب',
  PROJECT_MANAGER: 'مدير مشروع',
  FINANCE_MANAGER: 'المدير المالي',
  CEO: 'الرئيس التنفيذي',
  DEPUTY_CEO: 'نائب الرئيس التنفيذي',
  SENIOR_MANAGEMENT: 'الإدارة العليا',
  ADMIN: 'مسؤول النظام',
  AUDITOR: 'المدقق',
};

const isSensitive = (role: Role) => (SENSITIVE_ROLES as readonly Role[]).includes(role);
const isRegular = (role: Role) => (REGULAR_ROLES as readonly Role[]).includes(role);

type UserRow = Awaited<ReturnType<typeof loadUser>>;

const loadUser = (tx: Db | Tx, userId: string) =>
  tx.user.findUnique({
    where: { id: userId },
    include: { roles: { select: { role: true }, orderBy: { role: 'asc' } } },
  });

const requireUser = async (tx: Db | Tx, userId: string) => {
  const user = await loadUser(tx, userId);
  if (!user) throw new AppError('NOT_FOUND');
  return user;
};

export const toUserSummary = (user: NonNullable<UserRow>): z.input<typeof UserSummary> => ({
  id: user.id,
  fullName: user.fullName,
  email: user.email,
  status: user.status,
  roles: user.roles.map((row) => row.role),
});

const notSelf = (actor: AuthSession, userId: string, message: string) => {
  if (actor.userId === userId) throw new AppError('RULE_VIOLATION', message);
};

const holdsSensitiveRole = (user: NonNullable<UserRow>) =>
  user.roles.some((row) => isSensitive(row.role));

// ------------------------------------------------------------------------------------------------
// Users
// ------------------------------------------------------------------------------------------------

export interface UserListQuery {
  page: number;
  pageSize: number;
  q?: string | undefined;
  status?: 'INVITED' | 'ACTIVE' | 'DISABLED' | undefined;
}

export const listUsers = async (db: Db, query: UserListQuery) => {
  const search = query.q?.trim();
  const where = {
    ...(query.status ? { status: query.status } : {}),
    ...(search
      ? {
          OR: [
            { fullName: { contains: search, mode: 'insensitive' as const } },
            { email: { contains: search.toLowerCase() } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    db.user.count({ where }),
    db.user.findMany({
      where,
      include: { roles: { select: { role: true }, orderBy: { role: 'asc' } } },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return { items: rows.map(toUserSummary), page: query.page, pageSize: query.pageSize, total };
};

export const inviteUser = async (
  deps: AuthServiceDeps,
  actor: AuthSession,
  input: z.output<typeof InviteUserRequest>,
  correlationId: string,
  now: Date,
) => {
  const { user, link } = await withTransaction(deps.db, async (tx) => {
    const existing = await tx.user.findUnique({ where: { email: input.email } });
    if (existing) {
      throw new AppError('STATE_CONFLICT', 'A user with this email already exists.');
    }
    const created = await tx.user.create({
      data: {
        email: input.email,
        fullName: input.fullName,
        status: 'INVITED',
        createdAt: now,
        roles: { create: [...new Set(input.roles)].map((role) => ({ role, createdAt: now })) },
      },
    });
    const invitation = await issueInvitation(tx, deps.config, created.id, now);
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'user.invited',
      entityType: 'user',
      entityId: created.id,
      changes: { roles: input.roles, invitationExpiresAt: invitation.expiresAt.toISOString() },
      correlationId,
      occurredAt: now,
    });
    return { user: await requireUser(tx, created.id), link: invitation.link };
  });
  await deps.mailer.send(
    templates.invitation(user.email, user.fullName, link, deps.config.INVITATION_TTL_HOURS),
  );
  return toUserSummary(user);
};

export const disableUser = async (
  deps: AuthServiceDeps,
  actor: AuthSession,
  userId: string,
  reason: string,
  correlationId: string,
  now: Date,
) => {
  notSelf(actor, userId, 'You cannot disable your own account.');
  await withTransaction(deps.db, async (tx) => {
    const user = await requireUser(tx, userId);
    if (user.status === 'DISABLED') throw new AppError('STATE_CONFLICT');
    // Only an active ADMIN can call this and it can't target itself, so an active admin always remains.
    await tx.user.update({ where: { id: userId }, data: { status: 'DISABLED' } });
    const revoked = await revokeUserSessions(tx, userId, now);
    // Pending invitation or reset links die with the account.
    await tx.oneTimeToken.updateMany({
      where: { userId, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    if (holdsSensitiveRole(user)) {
      await notifyUsers(tx, await activeUsersWithRoles(tx, ['SENIOR_MANAGEMENT']), {
        type: 'user.disabled',
        title: `أوقف مسؤول النظام حساب ${user.fullName} (يحمل دورًا حساسًا)`,
        link: '/admin/users',
        now,
      });
    }
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'user.disabled',
      entityType: 'user',
      entityId: userId,
      changes: { status: { from: user.status, to: 'DISABLED' }, reason, sessionsRevoked: revoked },
      correlationId,
      occurredAt: now,
    });
  });
};

export const enableUser = async (
  deps: AuthServiceDeps,
  actor: AuthSession,
  userId: string,
  correlationId: string,
  now: Date,
) => {
  notSelf(actor, userId, 'You cannot enable your own account.');
  await withTransaction(deps.db, async (tx) => {
    const user = await requireUser(tx, userId);
    if (user.status !== 'DISABLED') throw new AppError('STATE_CONFLICT');
    // Without a password the account goes back to INVITED and needs a new invitation link.
    const next = user.passwordHash ? 'ACTIVE' : 'INVITED';
    await tx.user.update({ where: { id: userId }, data: { status: next } });
    await notifyUsers(tx, [userId], {
      type: 'user.enabled',
      title: 'أُعيد تفعيل حسابك في نقش',
      now,
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'user.enabled',
      entityType: 'user',
      entityId: userId,
      changes: { status: { from: 'DISABLED', to: next } },
      correlationId,
      occurredAt: now,
    });
  });
};

const grantRole = async (
  tx: Tx,
  userId: string,
  role: Role,
  audit: { actorUserId: string; correlationId: string; now: Date; adminRequestId?: string },
) => {
  const existing = await tx.userRole.findUnique({ where: { userId_role: { userId, role } } });
  if (existing) throw new AppError('STATE_CONFLICT', 'The user already holds this role.');
  await tx.userRole.create({ data: { userId, role, createdAt: audit.now } });
  await notifyUsers(tx, [userId], {
    type: 'user.role_granted',
    title: `مُنحت دور: ${ROLE_LABELS_AR[role]}`,
    now: audit.now,
  });
  await writeAudit(tx, {
    actor: { type: 'PRINCIPAL', userId: audit.actorUserId },
    action: 'user.role_granted',
    entityType: 'user',
    entityId: userId,
    changes: { role, adminRequestId: audit.adminRequestId ?? null },
    correlationId: audit.correlationId,
    occurredAt: audit.now,
  });
};

export const assignRegularRole = async (
  deps: AuthServiceDeps,
  actor: AuthSession,
  userId: string,
  role: Role,
  correlationId: string,
  now: Date,
) => {
  notSelf(actor, userId, 'You cannot change your own roles.');
  if (!isRegular(role)) {
    throw new AppError('RULE_VIOLATION', 'Sensitive roles are granted through an admin request.');
  }
  await withTransaction(deps.db, async (tx) => {
    const user = await requireUser(tx, userId);
    if (user.status === 'DISABLED') throw new AppError('STATE_CONFLICT');
    await grantRole(tx, userId, role, { actorUserId: actor.userId, correlationId, now });
  });
};

export const removeRegularRole = async (
  deps: AuthServiceDeps,
  actor: AuthSession,
  userId: string,
  role: Role,
  correlationId: string,
  now: Date,
) => {
  notSelf(actor, userId, 'You cannot change your own roles.');
  if (!isRegular(role)) {
    // OD-5 (approved 2026-11-18): sensitive roles are revoked through a ROLE_REVOCATION admin
    // request that Senior Management approves (maker-checker), never directly.
    throw new AppError(
      'RULE_VIOLATION',
      'Sensitive roles are revoked through an admin request approved by Senior Management.',
    );
  }
  await withTransaction(deps.db, async (tx) => {
    await requireUser(tx, userId);
    const removed = await tx.userRole.deleteMany({ where: { userId, role } });
    if (removed.count === 0)
      throw new AppError('STATE_CONFLICT', 'The user does not hold this role.');
    await notifyUsers(tx, [userId], {
      type: 'user.role_removed',
      title: `أُزيل دور: ${ROLE_LABELS_AR[role]}`,
      now,
    });
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'user.role_removed',
      entityType: 'user',
      entityId: userId,
      changes: { role },
      correlationId,
      occurredAt: now,
    });
  });
};

/**
 * ND-21 admin-assisted reset: a fresh one-time invitation link, handed to the user outside the
 * system. Accepting it sets a new password and requires a new authenticator. All sessions end now.
 * Senior Management is notified when the account holds a sensitive role.
 */
export const issueInvitationLink = async (
  deps: AuthServiceDeps,
  actor: AuthSession,
  userId: string,
  correlationId: string,
  now: Date,
): Promise<{ link: string; expiresAt: string }> => {
  notSelf(actor, userId, 'You cannot issue an access link for your own account.');
  return withTransaction(deps.db, async (tx) => {
    const user = await requireUser(tx, userId);
    if (user.status === 'DISABLED') throw new AppError('STATE_CONFLICT');
    const invitation = await issueInvitation(tx, deps.config, userId, now);
    const revoked = await revokeUserSessions(tx, userId, now);
    const sensitive = holdsSensitiveRole(user);
    if (sensitive) {
      await notifyUsers(tx, await activeUsersWithRoles(tx, ['SENIOR_MANAGEMENT']), {
        type: 'user.access_link_issued',
        title: `أصدر مسؤول النظام رابط دخول جديدًا لـ ${user.fullName} (يحمل دورًا حساسًا)`,
        link: '/admin/users',
        priority: 'URGENT',
        now,
      });
    }
    await writeAudit(tx, {
      actor: { type: 'PRINCIPAL', userId: actor.userId },
      action: 'user.access_link_issued',
      entityType: 'user',
      entityId: userId,
      changes: {
        expiresAt: invitation.expiresAt.toISOString(),
        sessionsRevoked: revoked,
        sensitiveRole: sensitive,
      },
      correlationId,
      occurredAt: now,
    });
    return { link: invitation.link, expiresAt: invitation.expiresAt.toISOString() };
  });
};

// ------------------------------------------------------------------------------------------------
// Admin requests (maker-checker for sensitive roles and project reactivation)
// ------------------------------------------------------------------------------------------------

const WITH_NAMES = {
  requestedBy: { select: { fullName: true } },
  beneficiary: { select: { fullName: true } },
} as const;

type AdminRequestRow = Awaited<ReturnType<Db['adminRequest']['findUniqueOrThrow']>> & {
  requestedBy?: { fullName: string };
  beneficiary?: { fullName: string } | null;
};

export const toAdminRequestDto = (row: AdminRequestRow): z.input<typeof AdminRequestDto> => ({
  id: row.id,
  type: row.type,
  status: row.status,
  payload: (row.payload ?? {}) as Record<string, unknown>,
  requestedBy: row.requestedById,
  ...(row.requestedBy ? { requestedByName: row.requestedBy.fullName } : {}),
  ...(row.beneficiary !== undefined ? { beneficiaryName: row.beneficiary?.fullName ?? null } : {}),
  beneficiaryUserId: row.beneficiaryUserId,
  decidedBy: row.decidedById,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

export interface AdminRequestListQuery {
  page: number;
  pageSize: number;
  status?: 'PENDING' | 'APPROVED' | 'REJECTED' | undefined;
}

/** ADMIN sees the requests they filed (own scope); SENIOR_MANAGEMENT sees all (catalog). */
export const listAdminRequests = async (
  db: Db,
  actor: AuthSession,
  query: AdminRequestListQuery,
) => {
  const seesAll = actor.roles.includes('SENIOR_MANAGEMENT');
  const where = {
    ...(query.status ? { status: query.status } : {}),
    ...(seesAll ? {} : { requestedById: actor.userId }),
  };
  const [total, rows] = await Promise.all([
    db.adminRequest.count({ where }),
    db.adminRequest.findMany({
      where,
      include: WITH_NAMES,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return { items: rows.map(toAdminRequestDto), page: query.page, pageSize: query.pageSize, total };
};

export const fileAdminRequest = async (
  db: Db,
  actor: AuthSession,
  input: z.output<typeof CreateAdminRequest>,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    let created;
    if (input.type === 'ROLE_GRANT') {
      if (input.beneficiaryUserId === actor.userId) {
        throw new AppError('RULE_VIOLATION', 'You cannot request a role for yourself.');
      }
      const beneficiary = await requireUser(tx, input.beneficiaryUserId);
      if (beneficiary.status === 'DISABLED') throw new AppError('STATE_CONFLICT');
      if (beneficiary.roles.some((row) => row.role === input.role)) {
        throw new AppError('STATE_CONFLICT', 'The user already holds this role.');
      }
      const pending = await tx.adminRequest.count({
        where: {
          type: 'ROLE_GRANT',
          status: 'PENDING',
          beneficiaryUserId: input.beneficiaryUserId,
          payload: { path: ['role'], equals: input.role },
        },
      });
      if (pending > 0) throw new AppError('STATE_CONFLICT', 'A pending request already exists.');
      created = await createAdminRequest(tx, {
        type: 'ROLE_GRANT',
        payload: { role: input.role, reason: input.reason },
        beneficiaryUserId: input.beneficiaryUserId,
        requestedById: actor.userId,
        correlationId,
      });
    } else if (input.type === 'ROLE_REVOCATION') {
      // OD-5: an Admin requests; Senior Management (not the requester, not the beneficiary)
      // decides; the role is removed only when the request is approved.
      if (input.beneficiaryUserId === actor.userId) {
        throw new AppError('RULE_VIOLATION', 'You cannot request revoking your own role.');
      }
      const beneficiary = await requireUser(tx, input.beneficiaryUserId);
      if (!beneficiary.roles.some((row) => row.role === input.role)) {
        throw new AppError('STATE_CONFLICT', 'The user does not hold this role.');
      }
      const pending = await tx.adminRequest.count({
        where: {
          type: 'ROLE_REVOCATION',
          status: 'PENDING',
          beneficiaryUserId: input.beneficiaryUserId,
          payload: { path: ['role'], equals: input.role },
        },
      });
      if (pending > 0) throw new AppError('STATE_CONFLICT', 'A pending request already exists.');
      created = await createAdminRequest(tx, {
        type: 'ROLE_REVOCATION',
        payload: { role: input.role, reason: input.reason },
        beneficiaryUserId: input.beneficiaryUserId,
        requestedById: actor.userId,
        correlationId,
      });
    } else {
      const project = await tx.project.findUnique({ where: { id: input.projectId } });
      if (!project) throw new AppError('NOT_FOUND');
      if (project.status !== 'ARCHIVED') {
        throw new AppError('STATE_CONFLICT', 'Only an archived project can be reactivated.');
      }
      const pending = await tx.adminRequest.count({
        where: {
          type: 'PROJECT_REACTIVATION',
          status: 'PENDING',
          payload: { path: ['projectId'], equals: input.projectId },
        },
      });
      if (pending > 0) throw new AppError('STATE_CONFLICT', 'A pending request already exists.');
      created = await createAdminRequest(tx, {
        type: 'PROJECT_REACTIVATION',
        payload: { projectId: input.projectId, reason: input.reason },
        requestedById: actor.userId,
        correlationId,
      });
    }
    // Senior Management decides: tell them a request is waiting (in-app).
    const deciders = (await activeUsersWithRoles(tx, ['SENIOR_MANAGEMENT'])).filter(
      (id) => id !== actor.userId && id !== created.beneficiaryUserId,
    );
    await notifyUsers(tx, deciders, {
      type: 'admin_request.created',
      title:
        input.type === 'ROLE_GRANT'
          ? `طلب منح دور ${ROLE_LABELS_AR[input.role]} بانتظار اعتمادك`
          : input.type === 'ROLE_REVOCATION'
            ? `طلب سحب دور ${ROLE_LABELS_AR[input.role]} بانتظار اعتمادك`
            : 'طلب إعادة تفعيل مشروع بانتظار اعتمادك',
      link: '/admin/requests',
      now,
    });
    return toAdminRequestDto(
      await tx.adminRequest.findUniqueOrThrow({ where: { id: created.id }, include: WITH_NAMES }),
    );
  });

export const decideRequest = async (
  db: Db,
  actor: AuthSession,
  requestId: string,
  decision: 'APPROVED' | 'REJECTED',
  reason: string | undefined,
  correlationId: string,
  now: Date,
) =>
  withTransaction(db, async (tx) => {
    const decided = await decideAdminRequest(tx, {
      id: requestId,
      decision,
      reason: reason ?? null,
      decidedById: actor.userId,
      correlationId,
      now,
    });
    const payload = (decided.payload ?? {}) as Record<string, unknown>;
    if (decision === 'APPROVED' && decided.type === 'ROLE_GRANT') {
      const role = payload['role'] as Role;
      const beneficiary = decided.beneficiaryUserId;
      if (!beneficiary || !isSensitive(role)) throw new Error('Malformed ROLE_GRANT request');
      const user = await requireUser(tx, beneficiary);
      if (user.status === 'DISABLED') throw new AppError('STATE_CONFLICT');
      await grantRole(tx, beneficiary, role, {
        actorUserId: actor.userId,
        correlationId,
        now,
        adminRequestId: decided.id,
      });
    }
    if (decision === 'APPROVED' && decided.type === 'ROLE_REVOCATION') {
      const role = payload['role'] as Role;
      const beneficiary = decided.beneficiaryUserId;
      if (!beneficiary || !isSensitive(role)) throw new Error('Malformed ROLE_REVOCATION request');
      const removed = await tx.userRole.deleteMany({ where: { userId: beneficiary, role } });
      if (removed.count === 0) {
        throw new AppError('STATE_CONFLICT', 'The user no longer holds this role.');
      }
      await notifyUsers(tx, [beneficiary], {
        type: 'user.role_removed',
        title: `سُحب دور: ${ROLE_LABELS_AR[role]}`,
        now,
      });
      await writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: actor.userId },
        action: 'user.role_revoked',
        entityType: 'user',
        entityId: beneficiary,
        changes: { role, adminRequestId: decided.id, requestedBy: decided.requestedById },
        correlationId,
        occurredAt: now,
      });
    }
    if (decision === 'APPROVED' && decided.type === 'PROJECT_REACTIVATION') {
      const projectId = payload['projectId'] as string;
      const updated = await tx.project.updateMany({
        where: { id: projectId, status: 'ARCHIVED' },
        data: { status: 'ACTIVE', archivedAt: null },
      });
      if (updated.count !== 1) throw new AppError('STATE_CONFLICT');
      await writeAudit(tx, {
        actor: { type: 'PRINCIPAL', userId: actor.userId },
        action: 'project.reactivated',
        entityType: 'project',
        entityId: projectId,
        changes: { status: { from: 'ARCHIVED', to: 'ACTIVE' }, adminRequestId: decided.id },
        correlationId,
        occurredAt: now,
      });
    }
    await notifyUsers(tx, [decided.requestedById], {
      type: decision === 'APPROVED' ? 'admin_request.approved' : 'admin_request.rejected',
      title: decision === 'APPROVED' ? 'اعتُمد طلبك الإداري' : 'رُفض طلبك الإداري',
      link: '/admin/requests',
      now,
    });
    return toAdminRequestDto(
      await tx.adminRequest.findUniqueOrThrow({ where: { id: decided.id }, include: WITH_NAMES }),
    );
  });
