// A1 endpoints (users and admin requests). Access rules come from the F1 catalog via the registry
// (users.manage, admin_requests.*, step-up on decisions); handlers enforce the record-level rules.
import {
  AdminRequestDto,
  type AssignRegularRoleRequest,
  type CreateAdminRequest,
  type DecideAdminRequest,
  type DisableUserRequest,
  type InviteUserRequest,
  Page,
  PageQuery,
  type RejectAdminRequest,
  Role,
  UserSummary,
  Uuid,
} from '@naqsh/contracts';
import { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import type { AuthServiceDeps } from './auth.service.js';
import {
  assignRegularRole,
  decideRequest,
  disableUser,
  enableUser,
  fileAdminRequest,
  inviteUser,
  issueInvitationLink,
  listAdminRequests,
  listUsers,
  removeRegularRole,
} from './users.service.js';

const UserListQuery = PageQuery.extend({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['INVITED', 'ACTIVE', 'DISABLED']).optional(),
});
const AdminRequestListQuery = PageQuery.extend({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
});
const UserPage = Page(UserSummary);
const AdminRequestPage = Page(AdminRequestDto);
export const InvitationLinkResponse = z.strictObject({
  link: z.url(),
  expiresAt: z.iso.datetime(),
});

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};
const param = (args: HandlerArgs, name: string) => parseOrThrow(Uuid, args.req.params[name]);

export const createUserRoutes = (deps: AuthServiceDeps): readonly RouteImplementation[] => [
  {
    method: 'GET',
    path: '/api/users',
    handler: async (args) => {
      const query = parseOrThrow(UserListQuery, args.req.query);
      args.res.json(UserPage.parse(await listUsers(deps.db, query)));
    },
  },
  {
    method: 'POST',
    path: '/api/users/invitations',
    handler: async (args) => {
      const body = args.body as z.output<typeof InviteUserRequest>;
      const user = await inviteUser(
        deps,
        actorOf(args),
        body,
        args.context.correlationId,
        args.now,
      );
      args.res.status(201).json(UserSummary.parse(user));
    },
  },
  {
    method: 'POST',
    path: '/api/users/{userId}/disable',
    handler: async (args) => {
      const body = args.body as z.output<typeof DisableUserRequest>;
      await disableUser(
        deps,
        actorOf(args),
        param(args, 'userId'),
        body.reason,
        args.context.correlationId,
        args.now,
      );
      args.res.status(204).end();
    },
  },
  {
    method: 'POST',
    path: '/api/users/{userId}/enable',
    handler: async (args) => {
      await enableUser(
        deps,
        actorOf(args),
        param(args, 'userId'),
        args.context.correlationId,
        args.now,
      );
      args.res.status(204).end();
    },
  },
  {
    method: 'POST',
    path: '/api/users/{userId}/roles',
    handler: async (args) => {
      const body = args.body as z.output<typeof AssignRegularRoleRequest>;
      await assignRegularRole(
        deps,
        actorOf(args),
        param(args, 'userId'),
        body.role,
        args.context.correlationId,
        args.now,
      );
      args.res.status(204).end();
    },
  },
  {
    method: 'DELETE',
    path: '/api/users/{userId}/roles/{role}',
    handler: async (args) => {
      const role = parseOrThrow(Role, args.req.params['role']);
      await removeRegularRole(
        deps,
        actorOf(args),
        param(args, 'userId'),
        role,
        args.context.correlationId,
        args.now,
      );
      args.res.status(204).end();
    },
  },
  {
    method: 'POST',
    path: '/api/users/{userId}/invitation-link',
    handler: async (args) => {
      const result = await issueInvitationLink(
        deps,
        actorOf(args),
        param(args, 'userId'),
        args.context.correlationId,
        args.now,
      );
      args.res.setHeader('Cache-Control', 'no-store');
      args.res.json(InvitationLinkResponse.parse(result));
    },
  },
  {
    method: 'GET',
    path: '/api/admin-requests',
    handler: async (args) => {
      const query = parseOrThrow(AdminRequestListQuery, args.req.query);
      args.res.json(AdminRequestPage.parse(await listAdminRequests(deps.db, actorOf(args), query)));
    },
  },
  {
    method: 'POST',
    path: '/api/admin-requests',
    handler: async (args) => {
      const body = args.body as z.output<typeof CreateAdminRequest>;
      const created = await fileAdminRequest(
        deps.db,
        actorOf(args),
        body,
        args.context.correlationId,
        args.now,
      );
      args.res.status(201).json(AdminRequestDto.parse(created));
    },
  },
  {
    method: 'POST',
    path: '/api/admin-requests/{id}/approve',
    handler: async (args) => {
      const body = args.body as z.output<typeof DecideAdminRequest>;
      const decided = await decideRequest(
        deps.db,
        actorOf(args),
        param(args, 'id'),
        'APPROVED',
        body.reason,
        args.context.correlationId,
        args.now,
      );
      args.res.json(AdminRequestDto.parse(decided));
    },
  },
  {
    method: 'POST',
    path: '/api/admin-requests/{id}/reject',
    handler: async (args) => {
      const body = args.body as z.output<typeof RejectAdminRequest>;
      const decided = await decideRequest(
        deps.db,
        actorOf(args),
        param(args, 'id'),
        'REJECTED',
        body.reason,
        args.context.correlationId,
        args.now,
      );
      args.res.json(AdminRequestDto.parse(decided));
    },
  },
];
