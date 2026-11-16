import { PolicyInputError } from '../errors.js';
import { FIN_POL_007_V2_0 } from '../policy-version.js';
import { detectReviewFindings, type ReviewDetectionInput } from '../review-flags.js';
import {
  DAY,
  id,
  plus,
  PROJECT_X,
  PROJECT_Y,
  settings,
  SUN_10,
  SUPPLIER_S,
  SUPPLIER_T,
} from './fixtures.js';

type Other = ReviewDetectionInput['others'][number];

const cfg = {
  'CFG-08.split_window_days': settings['CFG-08.split_window_days'],
  'CFG-08.duplicate_window_days': settings['CFG-08.duplicate_window_days'],
  'CFG-08.duplicate_amount_tolerance_percent':
    settings['CFG-08.duplicate_amount_tolerance_percent'],
  'CFG-08.related_window_days': settings['CFG-08.related_window_days'],
  'CFG-08.related_similarity_threshold': settings['CFG-08.related_similarity_threshold'],
};

const R = id(500);
const request = (totalAmount: string) => ({
  id: R,
  projectId: PROJECT_X,
  supplierId: SUPPLIER_S,
  totalAmount,
  referenceAt: SUN_10,
});
const other = (n: number, totalAmount: string, overrides: Partial<Other> = {}): Other => ({
  id: id(n),
  projectId: PROJECT_X,
  supplierId: SUPPLIER_S,
  totalAmount,
  referenceAt: plus(SUN_10, -3 * DAY),
  descriptionSimilarity: null,
  ...overrides,
});
const detect = (amount: string, others: Other[], s = cfg, policy = FIN_POL_007_V2_0) =>
  detectReviewFindings({ request: request(amount), others, policy, settings: s });
const kinds = (amount: string, others: Other[], s = cfg) =>
  detect(amount, others, s).map((f) => `${f.type}:${f.relatedRequestId.slice(-3)}`);

describe('detectReviewFindings: POSSIBLE_SPLIT (§5.4, ND-05)', () => {
  it('flags requests under a threshold that together reach it, with explainable evidence', () => {
    const a = other(501, '5000.00');
    expect(detect('6000.00', [a])).toEqual([
      {
        type: 'POSSIBLE_SPLIT',
        score: 'HIGH',
        requestId: R,
        relatedRequestId: a.id,
        indicators: {
          windowDays: 14,
          crossings: [
            {
              threshold: '10000.00',
              groupTotal: '11000.00',
              requests: [
                { requestId: R, totalAmount: '6000.00', referenceAt: SUN_10 },
                { requestId: a.id, totalAmount: '5000.00', referenceAt: a.referenceAt },
              ],
            },
          ],
        },
      },
    ]);
  });

  it.each([
    ['4000.00', '6000.00', true], // exactly the threshold would itself have needed Finance
    ['3999.99', '6000.00', false],
  ])('%s + %s → flagged %s', (mine, theirs, flagged) => {
    expect(kinds(mine, [other(501, theirs)])).toEqual(flagged ? ['POSSIBLE_SPLIT:501'] : []);
  });

  it.each([
    [14 * DAY, true],
    [14 * DAY + 1, false],
    [-14 * DAY, true],
  ])('uses a 14-day window around the request (offset %i ms)', (offset, flagged) => {
    expect(
      kinds('6000.00', [other(501, '5000.00', { referenceAt: plus(SUN_10, offset) })]),
    ).toEqual(flagged ? ['POSSIBLE_SPLIT:501'] : []);
  });

  it('groups three or more requests and flags each related one', () => {
    const findings = detect('4000.00', [other(501, '3000.00'), other(502, '3500.00')]);
    expect(findings.map((f) => f.relatedRequestId)).toEqual([id(501), id(502)]);
    expect(findings[0]?.indicators).toMatchObject({
      crossings: [{ threshold: '10000.00', groupTotal: '10500.00' }],
    });
  });

  it('checks each matrix threshold of the policy version', () => {
    const findings = detect('9000.00', [other(501, '8000.00'), other(502, '45000.00')]);
    expect(
      findings.map((f) => [
        f.relatedRequestId.slice(-3),
        (f.indicators['crossings'] as { threshold: string }[]).map((c) => c.threshold),
      ]),
    ).toEqual([
      ['501', ['10000.00', '50000.00']],
      ['502', ['50000.00']],
    ]);
  });

  it.each([
    ['a request already above the threshold', '12000.00', [other(501, '9000.00')]],
    ['a related request at the threshold', '6000.00', [other(501, '10000.00')]],
    ['another supplier', '6000.00', [other(501, '5000.00', { supplierId: SUPPLIER_T })]],
    ['another project', '6000.00', [other(501, '5000.00', { projectId: PROJECT_Y })]],
    ['the request itself', '6000.00', [other(500, '5000.00')]],
  ])('does not flag %s', (_label, amount, others) => {
    expect(kinds(amount, others)).toEqual([]);
  });

  it('reads the window from CFG-08 and the thresholds from the policy version', () => {
    expect(
      kinds('6000.00', [other(501, '5000.00')], { ...cfg, 'CFG-08.split_window_days': 2 }),
    ).toEqual([]);
    const policy = {
      ...FIN_POL_007_V2_0,
      version: 'test',
      thresholds: { financeFrom: '20000.00', ceoFrom: '90000.00' },
    };
    expect(detect('6000.00', [other(501, '5000.00')], cfg, policy)).toEqual([]);
  });
});

describe('detectReviewFindings: POSSIBLE_DUPLICATE', () => {
  it.each([
    ['1000.00', '990.01', true], // 0.999 %
    ['1000.00', '990.00', false], // exactly 1 %: not "less than 1 %"
    ['990.01', '1000.00', true], // symmetric
    ['1000.00', '1000.00', true],
    ['1000.00', '1010.10', true], // 0.9999 % of the larger amount
    ['1000.00', '1010.11', false],
  ])('%s vs %s → duplicate %s', (mine, theirs, flagged) => {
    expect(kinds(mine, [other(501, theirs)])).toEqual(flagged ? ['POSSIBLE_DUPLICATE:501'] : []);
  });

  it('carries its evidence', () => {
    expect(detect('1000.00', [other(501, '995.00')])[0]).toEqual({
      type: 'POSSIBLE_DUPLICATE',
      score: 'HIGH',
      requestId: R,
      relatedRequestId: id(501),
      indicators: {
        windowDays: 7,
        tolerancePercent: 1,
        amountDifference: '5.00',
        requests: [
          { requestId: R, totalAmount: '1000.00', referenceAt: SUN_10 },
          { requestId: id(501), totalAmount: '995.00', referenceAt: plus(SUN_10, -3 * DAY) },
        ],
      },
    });
  });

  it.each([
    [7 * DAY, true],
    [7 * DAY + 1, false],
  ])('uses a 7-day window (offset %i ms)', (offset, flagged) => {
    expect(
      kinds('1000.00', [other(501, '1000.00', { referenceAt: plus(SUN_10, -offset) })]),
    ).toEqual(flagged ? ['POSSIBLE_DUPLICATE:501'] : []);
  });

  it('needs the same project and supplier', () => {
    expect(
      kinds('1000.00', [
        other(501, '1000.00', { projectId: PROJECT_Y }),
        other(502, '1000.00', { supplierId: SUPPLIER_T }),
      ]),
    ).toEqual([]);
  });

  it('reads the tolerance from CFG-08', () => {
    expect(
      kinds('1000.00', [other(501, '994.00')], {
        ...cfg,
        'CFG-08.duplicate_amount_tolerance_percent': 0.5,
      }),
    ).toEqual([]);
    expect(
      kinds('1000.00', [other(501, '995.01')], {
        ...cfg,
        'CFG-08.duplicate_amount_tolerance_percent': 0.5,
      }),
    ).toEqual(['POSSIBLE_DUPLICATE:501']);
  });

  it('can raise a split and a duplicate flag on the same pair', () => {
    expect(kinds('6000.00', [other(501, '6000.00')])).toEqual([
      'POSSIBLE_SPLIT:501',
      'POSSIBLE_DUPLICATE:501',
    ]);
  });
});

describe('detectReviewFindings: POSSIBLE_RELATED', () => {
  it('flags the same supplier in any project with similar item descriptions, score MEDIUM', () => {
    const o = other(501, '30000.00', {
      projectId: PROJECT_Y,
      descriptionSimilarity: 0.6,
      referenceAt: plus(SUN_10, -30 * DAY),
    });
    expect(detect('1.00', [o])).toEqual([
      {
        type: 'POSSIBLE_RELATED',
        score: 'MEDIUM',
        requestId: R,
        relatedRequestId: o.id,
        indicators: {
          windowDays: 30,
          similarityThreshold: 0.6,
          similarity: 0.6,
          sameProject: false,
          requests: [
            { requestId: R, totalAmount: '1.00', referenceAt: SUN_10 },
            { requestId: o.id, totalAmount: '30000.00', referenceAt: o.referenceAt },
          ],
        },
      },
    ]);
  });

  it.each<[string, Partial<Other>]>([
    ['similarity below the threshold', { descriptionSimilarity: 0.59 }],
    ['similarity not measured', { descriptionSimilarity: null }],
    ['another supplier', { descriptionSimilarity: 0.9, supplierId: SUPPLIER_T }],
    ['outside 30 days', { descriptionSimilarity: 0.9, referenceAt: plus(SUN_10, -30 * DAY - 1) }],
  ])('does not flag %s', (_label, overrides) => {
    expect(kinds('1.00', [other(501, '30000.00', overrides)])).toEqual([]);
  });

  it('reads the threshold from CFG-08', () => {
    expect(
      kinds('1.00', [other(501, '30000.00', { descriptionSimilarity: 0.7 })], {
        ...cfg,
        'CFG-08.related_similarity_threshold': 0.8,
      }),
    ).toEqual([]);
  });
});

describe('detectReviewFindings: general', () => {
  it('never flags on the same project and supplier alone', () => {
    expect(kinds('1.00', [other(501, '40000.00', { referenceAt: SUN_10 })])).toEqual([]);
  });

  it('orders findings by type, then related request id', () => {
    const others = [
      other(503, '1000.00', { descriptionSimilarity: 1 }),
      other(502, '30000.00', { projectId: PROJECT_Y, descriptionSimilarity: 0.9 }),
      other(501, '9500.00'),
    ];
    expect(kinds('1000.00', others)).toEqual([
      'POSSIBLE_SPLIT:501',
      'POSSIBLE_SPLIT:503',
      'POSSIBLE_DUPLICATE:503',
      'POSSIBLE_RELATED:502',
      'POSSIBLE_RELATED:503',
    ]);
  });

  it('rejects malformed input', () => {
    expect(() => detect('1.00', [other(501, '1.00', { descriptionSimilarity: 1.5 })])).toThrow(
      PolicyInputError,
    );
    expect(() =>
      detect('1.00', [], { ...cfg, 'CFG-08.duplicate_amount_tolerance_percent': 0.001 }),
    ).toThrow(PolicyInputError);
  });
});
