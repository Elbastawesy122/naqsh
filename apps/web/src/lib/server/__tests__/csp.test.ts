import { buildContentSecurityPolicy, createNonce } from '../csp';

const directive = (policy: string, name: string) =>
  policy.split('; ').find((part) => part.startsWith(`${name} `) || part === name);

describe('Content Security Policy (spec §14.5)', () => {
  const policy = buildContentSecurityPolicy({
    nonce: 'abc123',
    dev: false,
    upgradeInsecureRequests: true,
  });

  it('allows scripts only by nonce, never unsafe-inline or unsafe-eval in production', () => {
    const scripts = directive(policy, 'script-src');
    expect(scripts).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
  });

  it.each([
    ["frame-ancestors 'none'"],
    ["object-src 'none'"],
    ["base-uri 'self'"],
    ["form-action 'self'"],
    ["connect-src 'self'"],
    ["font-src 'self'"],
    ["default-src 'self'"],
    ['upgrade-insecure-requests'],
  ])('contains %s', (expected) => {
    expect(policy.split('; ')).toContain(expected);
  });

  it("adds 'unsafe-eval' only in development, and no https upgrade on http", () => {
    const dev = buildContentSecurityPolicy({
      nonce: 'n',
      dev: true,
      upgradeInsecureRequests: false,
    });
    expect(directive(dev, 'script-src')).toContain("'unsafe-eval'");
    expect(dev).not.toContain('upgrade-insecure-requests');
  });

  it('creates distinct base64 nonces of 128 bits', () => {
    const first = createNonce();
    const second = createNonce();
    expect(first).not.toBe(second);
    expect(Buffer.from(first, 'base64')).toHaveLength(16);
  });
});
