// Input validation for every policy function (F5). Policy functions validate their inputs with
// Zod (reusing the F1 contracts) and throw PolicyInputError on malformed input. Business outcomes
// (a denied decision, a missing quotation) are never errors: they are returned as violations.
import type { z } from 'zod';

export class PolicyInputError extends Error {
  override readonly name = 'PolicyInputError';

  constructor(
    /** The policy function that rejected the input. */
    readonly rule: string,
    /** The Zod issues, for logs and the API error mapper. */
    readonly issues: readonly z.core.$ZodIssue[],
  ) {
    super(`Invalid input for policy rule "${rule}": ${issues.map((i) => i.message).join('; ')}`);
  }
}

/** Parses `input` with `schema` or throws PolicyInputError naming the rule. */
export function parseInput<T extends z.ZodType>(
  rule: string,
  schema: T,
  input: unknown,
): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new PolicyInputError(rule, result.error.issues);
  }
  return result.data;
}
