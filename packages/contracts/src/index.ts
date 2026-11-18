/**
 * @naqsh/contracts: shared Zod contracts, domain enums, permission, API and event catalogs, and
 * the n8n integration contracts. Owned by F1; shared and frozen after F1 (Schema Change PR).
 *
 * Conventions: API bodies use camelCase; event envelopes and the n8n integration API use
 * snake_case (§12.5). Money is a "1234.50" string in SAR. Inputs are strict: unknown fields
 * (such as a client-sent total) are rejected.
 */
export * from './common.js';
export * from './enums.js';
export * from './errors.js';
export * from './permissions.js';
export * from './events.js';
export * from './integration.js';
export * from './api-catalog.js';
export * from './modules/auth.js';
export * from './modules/projects.js';
export * from './modules/requests.js';
export * from './modules/approvals.js';
export * from './modules/operations.js';
export * from './modules/ai.js';
