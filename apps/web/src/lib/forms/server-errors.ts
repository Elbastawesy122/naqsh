// Maps an API failure onto a form (F4). Pure part is `formErrorsFrom`, unit-tested; the hook-form
// part is `applyApiError`.
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';

import { ApiError, USER_MESSAGES } from '@/lib/api';

export interface FormErrors {
  /** Field issues from `ErrorResponse.details` (server validation, §14.5). */
  readonly fields: readonly { readonly path: string; readonly message: string }[];
  /** Message for the whole form (generic Arabic text). */
  readonly form: string;
}

export function formErrorsFrom(error: unknown): FormErrors {
  if (error instanceof ApiError) return { fields: error.details, form: error.userMessage };
  return { fields: [], form: USER_MESSAGES.INTERNAL };
}

/** Root error key used by `<FormRootError />`. */
export const ROOT_SERVER_ERROR = 'root.server';

/**
 * Puts server field issues on their fields and a generic message on the form. Field paths are
 * the contract's dotted paths (e.g. "items.0.quantity"), which react-hook-form uses as well.
 */
export function applyApiError<T extends FieldValues>(
  setError: UseFormSetError<T>,
  error: unknown,
): void {
  const { fields, form } = formErrorsFrom(error);
  for (const issue of fields) {
    setError(issue.path as Path<T>, { type: 'server', message: issue.message });
  }
  setError(ROOT_SERVER_ERROR, { type: 'server', message: form });
}
