// AI support module (AI1, §13.2): capability switches and caps, the budget controller, run and
// suggestion records, and the assistant token. Public surface only; other modules import from here.
export { createAiIntegrationRoutes, createAiRoutes, gateOf } from './ai.routes.js';
export { AI_MODEL, askAssistant, listSuggestions } from './capabilities.service.js';
export {
  ASSISTANT_TOKEN_TTL_MS,
  capabilityStatus,
  costOf,
  type AiGate,
  listAiSettings,
  periodStarts,
  unavailableReason,
  usdUnits,
  verifyAssistantToken,
  type AvailabilityInput,
} from './ai.service.js';
