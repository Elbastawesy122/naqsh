// Public surface of the API client (F4). Feature modules import from '@/lib/api' only.
export { SESSION_PATH, adoptSession, apiRequest, fetchSession } from './client';
export type { ApiRequestOptions, HttpMethod, QueryParams, Session } from './client';
export { CSRF_HEADER } from './csrf';
export { uploadWithToken } from './direct-upload';
export { ApiError, USER_MESSAGES, isApiError } from './errors';
export type { ApiErrorCode, ClientErrorCode, FieldIssue } from './errors';
export { registerApiHandlers } from './handlers';
export type { ApiHandlers } from './handlers';
