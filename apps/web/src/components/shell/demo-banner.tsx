// Persistent demonstration-environment warning (owner decision 2026-11-17). Rendered by the root
// layout on every page (sign-in, signup and the application) when the server-side variable
// NAQSH_DEMO_MODE is "true". Server component: the flag is never shipped as client configuration.
export function DemoBanner() {
  if (process.env['NAQSH_DEMO_MODE'] !== 'true') return null;
  return (
    <div
      role="note"
      data-testid="demo-banner"
      className="sticky top-0 z-50 border-b border-amber-300 bg-amber-100 px-4 py-1.5 text-center text-sm font-medium text-amber-950"
    >
      بيئة تجريبية — Demo Environment — لا تستخدم بيانات حقيقية أو سرية.
    </div>
  );
}
