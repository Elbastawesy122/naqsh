import {
  AUDIT_HASH_VERSION,
  type AuditHashInput,
  canonicalJson,
  computeAuditHash,
  normalizeChanges,
} from '../audit/hash.js';

const base: AuditHashInput = {
  seq: '1',
  occurredAt: '2026-11-15T10:00:00.000Z',
  actorUserId: '0196f1a0-0000-7000-8000-000000000001',
  actorType: 'PRINCIPAL',
  delegationId: null,
  action: 'settings.updated',
  entityType: 'app_setting',
  entityId: 'CFG-02.quote_count',
  changes: { from: 3, to: 4, reason: 'test' },
  correlationId: 'cor_1',
  prevHash: null,
};

describe('canonicalJson', () => {
  it('sorts keys recursively, so jsonb key reordering does not change the hash', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it('drops undefined members like JSON.stringify and keeps unicode text', () => {
    expect(canonicalJson({ a: undefined, b: 'نقش' })).toBe('{"b":"نقش"}');
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a Date', new Date(0)],
    ['a bigint', 1n],
    ['a Map', new Map()],
  ])('rejects %s', (_name, value) => {
    expect(() => canonicalJson({ value })).toThrow(TypeError);
  });
});

describe('computeAuditHash', () => {
  it('is a 64-character lowercase hex SHA-256 and deterministic', () => {
    const hash = computeAuditHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(computeAuditHash({ ...base })).toBe(hash);
    expect(AUDIT_HASH_VERSION).toBe('naqsh-audit-v1');
  });

  it.each(Object.keys(base) as (keyof AuditHashInput)[])('changes when %s changes', (field) => {
    const altered: Record<string, unknown> = { ...base };
    altered[field] =
      field === 'changes'
        ? { from: 3, to: 5, reason: 'test' }
        : field === 'seq'
          ? '2'
          : `${String(base[field])}x`;
    expect(computeAuditHash(altered as unknown as AuditHashInput)).not.toBe(computeAuditHash(base));
  });

  it('links to the previous entry through prevHash', () => {
    const first = computeAuditHash(base);
    const second = computeAuditHash({ ...base, seq: '2', prevHash: first });
    expect(computeAuditHash({ ...base, seq: '2', prevHash: null })).not.toBe(second);
  });
});

describe('normalizeChanges', () => {
  it('returns what jsonb hands back', () => {
    expect(normalizeChanges(undefined)).toBeNull();
    expect(normalizeChanges({ a: undefined, b: -0, c: [1, 'x'] })).toEqual({ b: 0, c: [1, 'x'] });
  });

  it('rejects data that is not plain JSON', () => {
    expect(() => normalizeChanges({ at: new Date() })).toThrow(TypeError);
  });
});
