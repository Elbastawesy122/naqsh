// AI support routes (AI1 + AG1–AG4, §13.2–13.3). Access comes from the F1 catalog:
//  - Admin switches and caps (ai.manage_capabilities, step-up on change);
//  - suggestions and the assistant for signed-in users (visibility decided per suggestion);
//  - n8n under /integrations/v1/ai (scopes ai:runs, ai:suggestions): status, work lists, the
//    QUOTATION content, run reservation/result, and suggestions.
// Nothing here changes business data. The release gate and the EX-18 global cap come from config.
import {
  AiCapability,
  AiSuggestionListQuery,
  type AssistantAskRequest,
  type DecideAiSuggestionRequest,
  type FinishAiRunRequest,
  type RecordAiSuggestionRequest,
  type StartAiRunRequest,
  type UpdateAiSettingRequest,
  Uuid,
} from '@naqsh/contracts';
import type { z } from 'zod';

import {
  AppError,
  type Config,
  type CoreDeps,
  type HandlerArgs,
  type ObjectStorage,
  parseOrThrow,
  type RouteImplementation,
  withTransaction,
} from '../../core/index.js';
import type { IntegrationRoute } from '../notifications/index.js';
import {
  type AiGate,
  capabilityStatus,
  finishRun,
  globalCostThisMonth,
  issueAssistantToken,
  listAiSettings,
  recordSuggestion,
  startRun,
  updateAiSetting,
  usdUnits,
} from './ai.service.js';
import {
  askAssistant,
  attachmentContent,
  decideSuggestion,
  docWork,
  insightWork,
  listSuggestions,
  notifySuggestion,
  reviewWork,
} from './capabilities.service.js';

export const gateOf = (
  config: Pick<Config, 'AI_CAPABILITIES_RELEASED' | 'AI_GLOBAL_MONTHLY_CAP_USD'>,
): AiGate => ({
  released: config.AI_CAPABILITIES_RELEASED,
  globalCapUsd: config.AI_GLOBAL_MONTHLY_CAP_USD,
});

const actorOf = ({ session }: HandlerArgs) => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};

export const createAiRoutes = (
  core: Pick<CoreDeps, 'db' | 'config' | 'logger'>,
): readonly RouteImplementation[] => {
  const { db, config } = core;
  const gate = () => gateOf(config);
  return [
    {
      method: 'GET',
      path: '/api/ai/settings',
      handler: async (args) => {
        const spent = await globalCostThisMonth(db, args.now);
        args.res.json({
          items: await listAiSettings(db, gate(), args.now),
          released: config.AI_CAPABILITIES_RELEASED,
          global: {
            monthlyCapUsd: config.AI_GLOBAL_MONTHLY_CAP_USD,
            costThisMonthUsd: spent,
            reached: usdUnits(spent) >= usdUnits(config.AI_GLOBAL_MONTHLY_CAP_USD),
          },
        });
      },
    },
    {
      method: 'PATCH',
      path: '/api/ai/settings/{capability}',
      handler: async (args) => {
        const actor = actorOf(args);
        const capability = parseOrThrow(AiCapability, args.req.params['capability']);
        const change = args.body as z.output<typeof UpdateAiSettingRequest>;
        const view = await withTransaction(db, (tx) =>
          updateAiSetting(tx, {
            capability,
            change,
            actorUserId: actor.userId,
            gate: gate(),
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
        const userId = actorOf(args).userId;
        const token = await withTransaction(db, (tx) =>
          issueAssistantToken(tx, userId, gate(), args.now),
        );
        args.res.status(201).json(token);
      },
    },
    {
      method: 'POST',
      path: '/api/ai/assistant/ask',
      handler: async (args) => {
        const body = args.body as z.output<typeof AssistantAskRequest>;
        args.res.json(
          await askAssistant(
            { db, logger: core.logger, config },
            gate(),
            actorOf(args),
            body.question,
            args.now,
          ),
        );
      },
    },
    {
      method: 'GET',
      path: '/api/ai/suggestions',
      handler: async (args) => {
        const q = parseOrThrow(AiSuggestionListQuery, args.req.query);
        args.res.json(await listSuggestions(db, actorOf(args), q.subjectType, q.subjectId));
      },
    },
    {
      method: 'POST',
      path: '/api/ai/suggestions/{suggestionId}/decision',
      handler: async (args) => {
        const id = parseOrThrow(Uuid, args.req.params['suggestionId']);
        const body = args.body as z.output<typeof DecideAiSuggestionRequest>;
        args.res.json(
          await decideSuggestion(
            db,
            actorOf(args),
            id,
            body.decision,
            args.context.correlationId,
            args.now,
          ),
        );
      },
    },
  ];
};

export const createAiIntegrationRoutes = (
  storage: () => ObjectStorage,
): readonly IntegrationRoute[] => [
  {
    method: 'GET',
    path: '/integrations/v1/ai/capabilities/{capability}',
    handler: async ({ deps, req, res, now }) => {
      const capability = parseOrThrow(AiCapability, req.params['capability']);
      res.json(await capabilityStatus(deps.db, capability, gateOf(deps.config), now));
    },
  },
  {
    method: 'GET',
    path: '/integrations/v1/ai/work/doc',
    handler: async ({ deps, res, now }) => {
      res.json(await docWork(deps.db, gateOf(deps.config), now));
    },
  },
  {
    method: 'GET',
    path: '/integrations/v1/ai/attachments/{attachmentId}/content',
    handler: async ({ deps, req, res, now }) => {
      const id = parseOrThrow(Uuid, req.params['attachmentId']);
      res.json(await attachmentContent(deps.db, storage(), gateOf(deps.config), id, now));
    },
  },
  {
    method: 'GET',
    path: '/integrations/v1/ai/work/review',
    handler: async ({ deps, res, now }) => {
      res.json(await reviewWork(deps.db, gateOf(deps.config), now));
    },
  },
  {
    method: 'GET',
    path: '/integrations/v1/ai/work/insight',
    handler: async ({ deps, res, now }) => {
      res.json(await insightWork(deps, gateOf(deps.config), now));
    },
  },
  {
    method: 'POST',
    path: '/integrations/v1/ai/runs',
    handler: async ({ deps, body, res, now }) => {
      const input = body as z.output<typeof StartAiRunRequest>;
      const run = await withTransaction(deps.db, (tx) =>
        startRun(tx, input, gateOf(deps.config), now),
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
        gateOf(deps.config),
        now,
      );
      await notifySuggestion(deps.db, deps.logger, suggestion.suggestion_id, now);
      res.status(201).json(suggestion);
    },
  },
];
