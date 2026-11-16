// Shared by playwright.config.ts, the stub API and the specs. Test-only values: the origin
// "secret" exists solely to prove header injection against the local stub; it is not a
// credential (a repeated marker, long enough for the production-mode length check).
export const STUB_PORT = 4510;
export const STUB_ORIGIN = `http://127.0.0.1:${String(STUB_PORT)}`;
export const E2E_ORIGIN_SECRET = 'e2e-test-marker-'.repeat(3);

/** One `next start` per deployment mode, all from the same production build. */
export const PORTS = { production: 3100, preview: 3101, local: 3102 };
