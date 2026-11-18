import { ApiError } from '../api';
import { formErrorsFrom } from '../forms/server-errors';
import { NAV_ITEMS, isActive, visibleNavItems } from '../navigation';
import { createQueryKeys } from '../query/keys';
import { shouldRetry } from '../query/query-client';
import { loginUrl } from '../routes';

describe('navigation (UX only; the API enforces permissions)', () => {
  const modules = (roles: Parameters<typeof visibleNavItems>[0]) =>
    visibleNavItems(roles).map((item) => item.module);

  it('has one entry per module, each with a unique href', () => {
    const hrefs = NAV_ITEMS.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it('shows a requester requests but not audit or admin', () => {
    const visible = modules(['REQUESTER']);
    expect(visible).toContain('requests');
    expect(visible).not.toContain('audit');
    expect(visible).not.toContain('admin');
  });

  it('shows an auditor the audit log', () => {
    expect(modules(['AUDITOR'])).toContain('audit');
  });

  it('shows only permission-free entries without a session', () => {
    expect(modules([])).toEqual(['home', 'ai-support', 'notifications']);
  });

  it('marks the active entry', () => {
    const requests = NAV_ITEMS.find((item) => item.module === 'requests');
    const home = NAV_ITEMS.find((item) => item.module === 'home');
    expect(requests && isActive(requests, '/requests/123')).toBe(true);
    expect(home && isActive(home, '/requests')).toBe(false);
  });
});

describe('form error mapping', () => {
  it('returns field issues and the generic message from an ApiError', () => {
    const error = new ApiError({
      code: 'VALIDATION_FAILED',
      status: 400,
      details: [{ path: 'title', message: 'مطلوب' }],
    });
    expect(formErrorsFrom(error)).toEqual({
      fields: [{ path: 'title', message: 'مطلوب' }],
      form: 'تحقق من البيانات المدخلة.',
    });
  });

  it('falls back to a generic message for unknown errors', () => {
    expect(formErrorsFrom(new Error('x')).fields).toEqual([]);
  });
});

describe('query helpers', () => {
  it('builds hierarchical keys per module', () => {
    const keys = createQueryKeys('requests');
    expect(keys.all).toEqual(['requests']);
    expect(keys.list({ page: 2 })).toEqual(['requests', 'list', { page: 2 }]);
    expect(keys.detail('id-1')).toEqual(['requests', 'detail', 'id-1']);
  });

  it('retries transient errors only', () => {
    expect(shouldRetry(0, new ApiError({ code: 'UNAVAILABLE', status: 503 }))).toBe(true);
    expect(shouldRetry(0, new ApiError({ code: 'FORBIDDEN', status: 403 }))).toBe(false);
    expect(shouldRetry(2, new ApiError({ code: 'UNAVAILABLE', status: 503 }))).toBe(false);
  });
});

describe('loginUrl', () => {
  it('keeps same-site return paths and drops anything else', () => {
    expect(loginUrl('/requests?page=2')).toBe('/login?next=%2Frequests%3Fpage%3D2');
    expect(loginUrl('//evil.example')).toBe('/login?next=%2F');
    expect(loginUrl('https://evil.example')).toBe('/login?next=%2F');
  });
});
