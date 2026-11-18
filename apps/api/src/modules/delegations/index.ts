// Delegations module (C2): request, approve/reject (SM, not the delegate), end early, documents.
// Approvals (C1) read approved delegations and judge validity at each decision, so no scheduled job
// is needed to switch authority on or off.
export { createDelegationRoutes } from './delegations.routes.js';
export { listDelegations, toDelegationDto } from './delegations.service.js';
