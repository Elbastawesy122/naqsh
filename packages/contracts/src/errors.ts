// Uniform API error format (owned by F1, §14.5, §16.1).
// The user sees a generic message; details go to the logs. `details` only carries field-level
// validation issues, never stack traces, SQL or internal identifiers.
import { z } from 'zod';

import { CorrelationId } from './common.js';

export const ERROR_CODES = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  /** Step-up MFA needed (§14.3): the UI opens the shared re-authentication dialog (§17). */
  REAUTH_REQUIRED: 401,
  CSRF_INVALID: 403,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  /** The record changed since the user saw it (version mismatch, §7.4). */
  VERSION_CONFLICT: 409,
  /** Business-state conflict, e.g. the step was already decided (§6.5). */
  STATE_CONFLICT: 409,
  /** A business rule refused the action (e.g. supplier suspended, self-approval). */
  RULE_VIOLATION: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  /** Placeholder routes before their phase lands (F2 acceptance criterion). */
  NOT_IMPLEMENTED: 501,
  /** A dependency such as n8n or the AI provider is unavailable (§13.8). */
  UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
export const ErrorCode = z.enum(Object.keys(ERROR_CODES) as [ErrorCode, ...ErrorCode[]]);

export const FieldIssue = z.strictObject({
  path: z.string(),
  message: z.string(),
});

export const ErrorResponse = z.strictObject({
  error: z.strictObject({
    code: ErrorCode,
    message: z.string().min(1),
    correlationId: CorrelationId,
    details: z.array(FieldIssue).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

export const httpStatusFor = (code: ErrorCode): number => ERROR_CODES[code];
