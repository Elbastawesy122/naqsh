// The public entry point is the only surface other modules may use (F5: no module reimplements
// policy). This pins the runtime exports so a rule cannot silently disappear from the API.
import * as policy from '../index.js';
import { compareStrings, isBlank } from '../util.js';

const RUNTIME_EXPORTS = [
  'ACTIVE_POLICY_VERSION',
  'BUSINESS_TIME_ZONE',
  'CYCLE_TRANSITIONS',
  'DECLINED_PRIORITY',
  'DEFAULT_SETTINGS',
  'DELEGATION_TRANSITIONS',
  'DelegationFacts',
  'FIN_POL_007_V2_0',
  'FIN_POL_007_V2_1',
  'POLICY_VERSIONS',
  'PolicyInputError',
  'PolicyVersionSchema',
  'REQUEST_TRANSITIONS',
  'REVIEW_FLAG_SCORES',
  'SETTING_KEYS',
  'SettingsSchema',
  'Weekday',
  'addBusinessDays',
  'applyStepDecision',
  'buildCycleSteps',
  'closeActiveCycle',
  'comparePriority',
  'detectReviewFindings',
  'determineApprovalChain',
  'determineEligibleApprovers',
  'evaluateBudgetDeclaration',
  'evaluateDelegationApproval',
  'evaluateDelegationExpiry',
  'evaluateEndDelegationEarly',
  'evaluateQuoteRequirement',
  'evaluateRequestTransition',
  'evaluateStepDecision',
  'evaluateStepFollowUp',
  'findMultiStepApprovers',
  'findPolicyVersion',
  'fromHalalas',
  'isAllowedTransition',
  'isBusinessDay',
  'isDelegationEffective',
  'isRequestEditable',
  'resolveDecisionCapacity',
  'resolveSettings',
  'sortByPriority',
  'toHalalas',
  'validateDelegation',
  'validateSettingValue',
].sort();

describe('public API (index.ts)', () => {
  it('exports exactly the documented runtime surface', () => {
    expect(Object.keys(policy).sort()).toEqual(RUNTIME_EXPORTS);
  });

  it.each(RUNTIME_EXPORTS)('%s is defined', (name) => {
    expect((policy as Record<string, unknown>)[name]).toBeDefined();
  });

  it('exposes the business time zone and the fixed review-flag scores', () => {
    expect(policy.BUSINESS_TIME_ZONE).toBe('Asia/Riyadh');
    expect(policy.REVIEW_FLAG_SCORES).toEqual({
      POSSIBLE_SPLIT: 'HIGH',
      POSSIBLE_DUPLICATE: 'HIGH',
      POSSIBLE_RELATED: 'MEDIUM',
    });
  });
});

describe('internal helpers', () => {
  it('orders strings by code unit, independent of locale, with ties equal', () => {
    expect(compareStrings('a', 'b')).toBe(-1);
    expect(compareStrings('b', 'a')).toBe(1);
    expect(compareStrings('a', 'a')).toBe(0);
    expect(compareStrings('Z', 'a')).toBe(-1);
  });

  it('treats null, undefined and whitespace as blank', () => {
    expect(isBlank(null)).toBe(true);
    expect(isBlank(undefined)).toBe(true);
    expect(isBlank(' \t ')).toBe(true);
    expect(isBlank(' x ')).toBe(false);
  });
});
