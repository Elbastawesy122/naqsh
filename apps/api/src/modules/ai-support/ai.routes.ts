// AI support routes (AI1, §13.2). Access comes from the F1 catalog: Admin switches and caps
// (ai.manage_capabilities, step-up on change), the assistant token (any signed-in user; refused
// while ASSIST is unavailable), and the n8n records under /integrations/v1/ai (scopes ai:runs,
// ai:suggestions). None of these changes business data.
import {
  AiCapability,
  type FinishAiRunRequest,
  type RecordAiSuggestionRequest,
  type StartAiRunRequest,
  type UpdateAiSettingRequest,
  Uuid,
} from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  type CoreDeps,
  parseOrThrow,
  type RouteImplementation,
  withTransaction,
} from '../../core/index.js';
import type { IntegrationRoute } from '../notifications/index.js';
import {
  capabilityStatus,
  finishRun,
  issueAssistantToken,
  listAiSettings,
  recordSuggestion,
  startRun,
  updateAiSetting,
} from './ai.service.js';

export const createAiRoutes = (
  core: Pick<CoreDeps, 'db' | 'config'>,
): readonly RouteImplementation[] => {
  const { db, config } = core;
  const released = () => config.AI_CAPABILITIES_RELEASED;
  return [
    {
      method: 'GET',
      path: '/api/ai/settings',
      handler: async (args) => {
        args.res.json({
          items: await listAiSettings(db, released(), args.now),
          released: released(),
        });
      },
    },
    {
      method: 'PATCH',
      path: '/api/ai/settings/{capability}',
      handler: async (args) => {
        if (!args.session) throw new AppError('UNAUTHENTICATED');
        const capability = parseOrThrow(AiCapability, args.req.params['capability']);
        const change = args.body as z.output<typeof UpdateAiSettingRequest>;
        const actorUserId = args.session.userId;
        const view = await withTransaction(db, (tx) =>
          updateAiSetting(tx, {
            capability,
            change,
            actorUserId,
            released: released(),
            correlationId: args.context.correlationId,
            now: args.now,
          }),
        );
        args.res.json(view);
      },
    },
    {
      method: 'POST',
      path: '/api/ai/assistant/token',
      handler: async (args) => {
        if (!args.session) throw new AppError('UNAUTHENTICATED');
        const userId = args.session.userId;
        const token = await withTransaction(db, (tx) =>
          issueAssistantToken(tx, userId, released(), args.now),
        );
        args.res.status(201).json(token);
      },
    },
  ];
};

export const createAiIntegrationRoutes = (): readonly IntegrationRoute[] => [
  {
    method: 'GET',
    path: '/integrations/v1/ai/capabilities/{capability}',
    handler: async ({ deps, req, res, now }) => {
      const capability = parseOrThrow(AiCapability, req.params['capability']);
      res.json(
        await capabilityStatus(deps.db, capability, deps.config.AI_CAPABILITIES_RELEASED, now),
      );
    },
  },
  {
    method: 'POST',
    path: '/integrations/v1/ai/runs',
    handler: async ({ deps, body, res, now }) => {
      const input = body as z.output<typeof StartAiRunRequest>;
      const run = await withTransaction(deps.db, (tx) =>
        startRun(tx, input, deps.config.AI_CAPABILITIES_RELEASED, now),
      );
      res.status(201).json(run);
    },
  },
  {
    method: 'POST',
    path: '/integrations/v1/ai/runs/{runId}/result',
    handler: async ({ deps, body, req, res, now }) => {
      const runId = parseOrThrow(Uuid, req.params['runId']);
      await finishRun(deps.db, runId, body as z.output<typeof FinishAiRunRequest>, now);
      res.status(204).end();
    },
  },
  {
    method: 'POST',
    path: '/integrations/v1/ai/suggestions',
    handler: async ({ deps, body, res, now }) => {
      const input = body as z.output<typeof RecordAiSuggestionRequest>;
      const suggestion = await recordSuggestion(
        deps.db,
        {
          runId: input.run_id,
          subjectType: input.subject_type,
          subjectId: input.subject_id,
          payload: input.payload,
        },
        deps.config.AI_CAPABILITIES_RELEASED,
        now,
      );
      res.status(201).json(suggestion);
    },
  },
];
