// Versioned financial policy (§5.1, §16.3 CFG-01). The approval-matrix thresholds (10,000 and
// 50,000 SAR) are NOT app settings: they are part of the policy version in code, and changing them
// means publishing a new policy version. Every approval cycle stores `policy_code` and
// `policy_version` (§7.1), so a cycle can always be re-evaluated with the version it started under.
import { Money } from '@naqsh/contracts';
import { z } from 'zod';

import { parseInput } from './errors.js';
import { toHalalas } from './money.js';

export const PolicyVersionSchema = z
  .strictObject({
    code: z.string().min(1),
    version: z.string().min(1),
    /** First day the version applies (informational; the active version is CFG-01). */
    effectiveFrom: z.iso.date(),
    /**
     * Matrix thresholds, VAT-inclusive (D-28, M-03). An amount at or above a threshold needs that
     * approval: "from 10,000" and "50,000 or more" (§5.1).
     */
    thresholds: z.strictObject({
      financeFrom: Money,
      ceoFrom: Money,
    }),
  })
  .refine((p) => toHalalas(p.thresholds.financeFrom) < toHalalas(p.thresholds.ceoFrom), {
    message: 'The Finance threshold must be below the CEO threshold',
    path: ['thresholds'],
  });
export type PolicyVersion = z.infer<typeof PolicyVersionSchema>;

/** FIN-POL-007 Version 2.0, effective 01/01/2026 (§5.1). */
export const FIN_POL_007_V2_0: PolicyVersion = Object.freeze({
  code: 'FIN-POL-007',
  version: '2.0',
  effectiveFrom: '2026-01-01',
  thresholds: Object.freeze({ financeFrom: '10000.00', ceoFrom: '50000.00' }),
});

/** Every policy version the system knows. A new version is added here, never edited in place. */
export const POLICY_VERSIONS: readonly PolicyVersion[] = Object.freeze([FIN_POL_007_V2_0]);

/** CFG-01: the active policy version (in code, not in app_settings, §16.3). */
export const ACTIVE_POLICY_VERSION: PolicyVersion = FIN_POL_007_V2_0;

const PolicyRef = z.strictObject({ code: z.string().min(1), version: z.string().min(1) });

/**
 * Looks up a policy version by the code and version stored on an approval cycle.
 * Returns null for an unknown pair so the caller decides how to report it.
 */
export function findPolicyVersion(ref: { code: string; version: string }): PolicyVersion | null {
  const { code, version } = parseInput('findPolicyVersion', PolicyRef, ref);
  return POLICY_VERSIONS.find((p) => p.code === code && p.version === version) ?? null;
}
