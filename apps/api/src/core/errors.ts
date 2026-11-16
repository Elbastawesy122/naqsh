// Uniform errors (F2, §14.5, §16.1). Every error leaves the API as the F1 `ErrorResponse`:
// a generic message for the user, the correlation id, and field issues for validation errors
// only. Details (stack, SQL, internal ids) go to the logs, never to the response.
import { type ErrorCode, type ErrorResponse, httpStatusFor } from '@naqsh/contracts';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { z } from 'zod';

import { requestContext } from './context.js';
import { errorFields } from './logger.js';

export interface FieldIssue {
  readonly path: string;
  readonly message: string;
}

const GENERIC_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'The request is invalid.',
  UNAUTHENTICATED: 'Sign-in is required.',
  REAUTH_REQUIRED: 'Please confirm your identity again to continue.',
  CSRF_INVALID: 'The request could not be verified.',
  FORBIDDEN: 'You do not have permission to perform this action.',
  NOT_FOUND: 'The requested resource was not found.',
  VERSION_CONFLICT: 'The record changed since you opened it. Reload and try again.',
  STATE_CONFLICT: 'The action no longer applies to the current state of the record.',
  RULE_VIOLATION: 'The action is not allowed by the business rules.',
  RATE_LIMITED: 'Too many requests. Please wait and try again.',
  INTERNAL: 'An unexpected error occurred.',
  NOT_IMPLEMENTED: 'This feature is not available yet.',
  UNAVAILABLE: 'The service is temporarily unavailable.',
};

/** An expected, user-facing failure. `message` must be safe to show to the user. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: readonly FieldIssue[] | undefined;

  constructor(code: ErrorCode, message?: string, details?: readonly FieldIssue[]) {
    super(message ?? GENERIC_MESSAGES[code]);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }

  get status(): number {
    return httpStatusFor(this.code);
  }
}

export const issuesOf = (error: z.ZodError): FieldIssue[] =>
  error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));

/**
 * Parses client input with a contract, turning a failure into a VALIDATION_FAILED AppError.
 * Only client input goes through here: a ZodError thrown anywhere else is a bug (500).
 */
export const parseOrThrow = <S extends z.ZodType>(schema: S, input: unknown): z.output<S> => {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError('VALIDATION_FAILED', undefined, issuesOf(result.error));
  }
  return result.data;
};

export const errorBody = (
  code: ErrorCode,
  correlationId: string,
  message?: string,
  details?: readonly FieldIssue[],
): ErrorResponse => ({
  error: {
    code,
    message: message ?? GENERIC_MESSAGES[code],
    correlationId,
    ...(details && details.length > 0 ? { details: [...details] } : {}),
  },
});

/** Body-parser failures carry `type` and `status`; they are client errors, not crashes. */
const isBodyParserError = (error: unknown): error is { type: string; status: number } =>
  typeof error === 'object' &&
  error !== null &&
  'type' in error &&
  typeof error.type === 'string' &&
  error.type.startsWith('entity.');

const toAppError = (error: unknown): AppError | undefined => {
  if (error instanceof AppError) return error;
  if (isBodyParserError(error)) {
    return new AppError(
      'VALIDATION_FAILED',
      error.type === 'entity.too.large' ? 'The request body is too large.' : undefined,
    );
  }
  return undefined;
};

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError('NOT_FOUND'));
};

export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const context = requestContext(req);
  const appError = toAppError(error);
  if (appError) {
    if (appError.status >= 500) context.logger.error('request failed', errorFields(error));
    res
      .status(appError.status)
      .json(errorBody(appError.code, context.correlationId, appError.message, appError.details));
    return;
  }
  context.logger.error('unhandled error', errorFields(error));
  res.status(httpStatusFor('INTERNAL')).json(errorBody('INTERNAL', context.correlationId));
};
