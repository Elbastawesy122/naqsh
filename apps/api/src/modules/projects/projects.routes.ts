// A2 project and department endpoints. Access rules come from the F1 catalog via the registry.
import {
  type AddProjectMemberRequest,
  type AssignProjectManagersRequest,
  type CreateDepartmentRequest,
  type CreateProjectRequest,
  DepartmentDto,
  LookupResponse,
  Page,
  PageQuery,
  ProjectDto,
  type UpdateDepartmentRequest,
  type UpdateProjectRequest,
  Uuid,
} from '@naqsh/contracts';
import { z } from 'zod';

import {
  AppError,
  type AuthSession,
  type CoreDeps,
  type HandlerArgs,
  parseOrThrow,
  type RouteImplementation,
} from '../../core/index.js';
import {
  addMember,
  archiveProject,
  assignManagers,
  createDepartment,
  createProject,
  getProject,
  listDepartments,
  listProjects,
  lookupProjectManagers,
  removeMember,
  renameProject,
  updateDepartment,
} from './projects.service.js';

const ProjectListQuery = PageQuery.extend({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
});
const ProjectPage = Page(ProjectDto);
export const ProjectDetail = ProjectDto.extend({
  members: z.array(z.strictObject({ userId: Uuid, fullName: z.string() })),
});
const DepartmentList = z.strictObject({ items: z.array(DepartmentDto) });

const actorOf = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};
const id = (args: HandlerArgs, name: string) => parseOrThrow(Uuid, args.req.params[name]);

export const createProjectRoutes = (core: Pick<CoreDeps, 'db'>): readonly RouteImplementation[] => {
  const { db } = core;
  return [
    {
      method: 'GET',
      path: '/api/lookups/project-managers',
      handler: async (args) => {
        args.res.json(LookupResponse.parse({ items: await lookupProjectManagers(db) }));
      },
    },
    {
      method: 'GET',
      path: '/api/projects',
      handler: async (args) => {
        const query = parseOrThrow(ProjectListQuery, args.req.query);
        args.res.json(ProjectPage.parse(await listProjects(db, actorOf(args), query)));
      },
    },
    {
      method: 'GET',
      path: '/api/projects/{projectId}',
      handler: async (args) => {
        args.res.json(
          ProjectDetail.parse(await getProject(db, actorOf(args), id(args, 'projectId'))),
        );
      },
    },
    {
      method: 'POST',
      path: '/api/projects',
      handler: async (args) => {
        const body = args.body as z.output<typeof CreateProjectRequest>;
        const project = await createProject(
          db,
          actorOf(args),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.status(201).json(ProjectDto.parse(project));
      },
    },
    {
      method: 'PATCH',
      path: '/api/projects/{projectId}',
      handler: async (args) => {
        const body = args.body as z.output<typeof UpdateProjectRequest>;
        const project = await renameProject(
          db,
          actorOf(args),
          id(args, 'projectId'),
          body.name,
          args.context.correlationId,
          args.now,
        );
        args.res.json(ProjectDto.parse(project));
      },
    },
    {
      method: 'POST',
      path: '/api/projects/{projectId}/archive',
      handler: async (args) => {
        const project = await archiveProject(
          db,
          actorOf(args),
          id(args, 'projectId'),
          args.context.correlationId,
          args.now,
        );
        args.res.json(ProjectDto.parse(project));
      },
    },
    {
      method: 'PUT',
      path: '/api/projects/{projectId}/managers',
      handler: async (args) => {
        const body = args.body as z.output<typeof AssignProjectManagersRequest>;
        const project = await assignManagers(
          db,
          actorOf(args),
          id(args, 'projectId'),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.json(ProjectDto.parse(project));
      },
    },
    {
      method: 'POST',
      path: '/api/projects/{projectId}/members',
      handler: async (args) => {
        const body = args.body as z.output<typeof AddProjectMemberRequest>;
        await addMember(
          db,
          actorOf(args),
          id(args, 'projectId'),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.status(204).end();
      },
    },
    {
      method: 'DELETE',
      path: '/api/projects/{projectId}/members/{userId}',
      handler: async (args) => {
        await removeMember(
          db,
          actorOf(args),
          id(args, 'projectId'),
          id(args, 'userId'),
          args.context.correlationId,
          args.now,
        );
        args.res.status(204).end();
      },
    },
    {
      method: 'GET',
      path: '/api/departments',
      handler: async (args) => {
        args.res.json(DepartmentList.parse({ items: await listDepartments(db) }));
      },
    },
    {
      method: 'POST',
      path: '/api/departments',
      handler: async (args) => {
        const body = args.body as z.output<typeof CreateDepartmentRequest>;
        const department = await createDepartment(
          db,
          actorOf(args),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.status(201).json(DepartmentDto.parse(department));
      },
    },
    {
      method: 'PATCH',
      path: '/api/departments/{departmentId}',
      handler: async (args) => {
        const body = args.body as z.output<typeof UpdateDepartmentRequest>;
        const department = await updateDepartment(
          db,
          actorOf(args),
          id(args, 'departmentId'),
          body,
          args.context.correlationId,
          args.now,
        );
        args.res.json(DepartmentDto.parse(department));
      },
    },
  ];
};
