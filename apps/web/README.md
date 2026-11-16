# @naqsh/web

Arabic-first, right-to-left frontend for Naqsh (spec §17). It's built with Next.js 16 (App Router), TypeScript, Tailwind CSS v4, shadcn/ui on Radix, TanStack Query, and React Hook Form with Zod. It is UI only: there is no business logic, and there are no business API routes or Server Actions. Hiding a button never replaces a server-side check.

| Path                                                                                            | Owner                                                |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Layout, navigation, route guard, `src/components/`, `src/lib/`, `src/proxy.ts`, Vercel settings | F4                                                   |
| `src/app/(app)/<module>/`, `src/features/<module>/`                                             | That module's phase (see `docs/MODULE_OWNERSHIP.md`) |

**Status:** F4 foundation is implemented. Module screens are not part of it; each module phase adds them.

## Commands

```bash
pnpm --filter @naqsh/web dev          # http://localhost:3000, webpack (copy .env.example to .env.local first)
pnpm --filter @naqsh/web build        # production build, webpack (see "Build: webpack")
pnpm --filter @naqsh/web typecheck    # next typegen + tsc
pnpm --filter @naqsh/web test         # Jest unit tests
pnpm --filter @naqsh/web test:e2e     # Playwright smoke tests (needs a build and a browser; see below)
pnpm --filter @naqsh/web test:e2e:deployed   # checks against real Vercel URLs (opt-in)
```

## Structure

```text
src/
├── proxy.ts                    # /api/* same-origin rewrite + secret header; per-request CSP nonce
├── app/
│   ├── layout.tsx              # <html lang="ar" dir="rtl">, Arabic font, providers
│   ├── providers.tsx           # Radix Direction (rtl), TanStack Query, re-auth dialog, login redirect
│   ├── (app)/layout.tsx        # Shared shell for every module route
│   ├── (app)/page.tsx          # Home
│   ├── dev/ui-gallery/         # Component gallery for RTL review (T-10); never served in Production
│   ├── error.tsx, not-found.tsx
│   └── globals.css             # Tailwind v4 + shadcn tokens
├── components/
│   ├── shell/                  # App shell: sidebar, mobile sheet, user menu
│   └── ui/                     # shadcn/ui primitives + shared domain components (frozen after F4)
├── lib/
│   ├── api/                    # API client: cookies, CSRF, error conversion, re-auth retry
│   ├── server/                 # Server-only: proxy decision, CSP builder
│   ├── query/                  # TanStack Query client, key factory, useSession
│   ├── forms/                  # useZodForm, server-error mapping, Arabic Zod locale
│   ├── i18n/labels.ts          # Arabic labels for F1 enums
│   ├── format.ts               # Money and date formatting
│   ├── navigation.ts           # One nav entry per module
│   └── routes.ts
└── features/<module>/          # Module code (owned by each module phase)
e2e/                            # Playwright smoke tests + stub upstream API
```

## API access: same origin, rewrite, secret header (§14.4, §18.2)

The browser only ever calls `/api/*` on its own origin, the Vercel URL. `src/proxy.ts` (Next.js 16's renamed middleware) runs on the server and rewrites each `/api/*` request to `NAQSH_API_ORIGIN`. On the way, it adds `X-Origin-Secret: NAQSH_ORIGIN_SECRET`. Any `X-Origin-Secret` sent by a client is discarded first. The secret is never in a `NEXT_PUBLIC_*` variable, the client bundle, a response, or a log line.

The rewrite lives in `proxy.ts`, not in `vercel.json` or `next.config.ts` `rewrites()`, because those can't add a request header. `proxy.ts` can add it server-side and can refuse to forward based on the environment.

`resolveApiProxy` (`src/lib/server/api-proxy.ts`) decides when to forward:

| Environment                                             | Result                                                                                                     |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Vercel `VERCEL_ENV=production`, both variables valid    | Forward, with the secret                                                                                   |
| Vercel Production, a variable missing or invalid        | **Fail closed**: 503 `UNAVAILABLE`. The origin must be https and the secret 32+ characters.                |
| Vercel Preview / Development (any non-production value) | **Never forward**: 503 `UNAVAILABLE` + `x-naqsh-api-proxy: disabled`, even if the variables leaked into it |
| Not on Vercel, `NAQSH_API_ORIGIN` is a loopback origin  | Forward; the secret is optional (local dev, Playwright stub)                                               |
| Not on Vercel, `NAQSH_API_ORIGIN` is any other origin   | 503 `UNAVAILABLE`: a deployment misdetected as "local" can never reach Railway                             |
| Not on Vercel, no `NAQSH_API_ORIGIN`                    | 503 `UNAVAILABLE`                                                                                          |

Preview has three layers of protection: the variables are scoped to Production only, the `VERCEL_ENV` check above, and Vercel Deployment Protection on Preview. The loopback-only rule for local mode is a fourth.

### Request headers sent upstream: explicit allowlist

`upstreamHeaders()` builds the upstream header set from scratch. Next.js deletes every incoming header that the proxy does not return in its request-header override, so only these reach the API:

| Header                                                                                         | Why                                                     |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `accept`, `accept-encoding`, `accept-language`, `content-type`, `content-length`, `user-agent` | Ordinary request semantics and body framing             |
| `cookie`                                                                                       | First-party HttpOnly session cookie (§14.4)             |
| `x-csrf-token`                                                                                 | Session-bound CSRF token (`src/lib/api/csrf.ts`)        |
| `origin`, `sec-fetch-site`                                                                     | CSRF `Origin` check in the API (§14.4, F3)              |
| `if-match`, `if-none-match`                                                                    | Conditional requests                                    |
| `x-origin-secret`                                                                              | Set from `NAQSH_ORIGIN_SECRET` only; never the client's |
| `x-forwarded-for`                                                                              | Production only: one address from Vercel's `x-real-ip`  |

Everything else is dropped, notably the client's `Host`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Real-IP`, `Forwarded`, `X-Correlation-Id` (the API assigns its own), `X-Origin-Secret` and `Authorization` (sessions are cookies; the §14.4 upload-token fallback goes to Railway directly). The upstream `Host` comes from the rewrite target: `next start` proxies with `changeOrigin`.

The API trusts the first `X-Forwarded-For` entry for rate limiting once the secret is valid (ND-37, F2). The proxy therefore never passes the client's value. In Production it sends a single address taken from `x-real-ip`, which Vercel sets to the connecting client and overwrites if the client sent one. Locally it sends none. That Vercel behaviour, for requests proxied this way, can only be confirmed on a real deployment (see "Deferred to the Deployment phase").

### Vercel configuration (to apply at first deployment)

- **Root Directory:** `apps/web`. Framework: Next.js. `vercel.json` sets `buildCommand: pnpm run build`, so Vercel uses the webpack build script rather than a bare `next build` (Turbopack). Install uses the workspace's pnpm.
- **Function region:** `sfo1` (`vercel.json`), close to Railway US West (D-52). This is a single region, which Hobby allows.
- **Environment variables, Production scope only:**
  - `NAQSH_API_ORIGIN`: the Railway API origin, for example `https://<service>.up.railway.app`, with no path.
  - `NAQSH_ORIGIN_SECRET`: a long random value, the same one the API checks (F2). Mark it Sensitive.
  - Never define either variable for Preview or Development.
- **Deployment Protection:** "Standard Protection" (preview deployments only). The project currently has `all_except_custom_domains` (readiness §8). With no custom domain (D-50), that would put the production `*.vercel.app` URL behind a Vercel login too. This is a free setting; no plan change is needed. **Vercel stays on Hobby.**
- After deploying: `NAQSH_E2E_PRODUCTION_URL=... NAQSH_E2E_PREVIEW_URL=... pnpm --filter @naqsh/web test:e2e:deployed`.

## API client (`src/lib/api`)

- `apiRequest(path, { method, body, query, schema, signal })` accepts only same-origin `/api/...` paths. It sends `credentials: 'same-origin'`, so the HttpOnly, first-party session cookie travels with every request. It can validate the response with an F1 Zod contract.
- **CSRF:** every state-changing request carries `X-CSRF-Token`. The token comes from `GET /api/auth/me` (`MeResponse.csrfToken`) and is held in memory only. A `CSRF_INVALID` response refreshes the token and retries once. **F2/F3 must read the `X-CSRF-Token` header**; F1 did not fix a name, so this README defines it.
- **Errors:** every failure is an `ApiError` with `code` (an F1 `ErrorCode`, `NETWORK_ERROR`, or `INVALID_RESPONSE`), `status`, `correlationId`, and field-level `details`. When the body isn't the uniform `ErrorResponse`, the code is derived from the HTTP status. The UI shows `userMessage`, a generic Arabic message per code, and never shows server text (§14.5).
- `REAUTH_REQUIRED`: the shared re-auth dialog opens. It posts a 6-digit code to `POST /api/auth/reauth` (built in F3), and the original request is retried once. If the user cancels, the request fails.
- `UNAUTHENTICATED`: the token is cleared and the app redirects to `/login?next=…`. F3 builds the login page.

## Shared UI

- **Primitives** (`components/ui`): button, badge, input/textarea, label, checkbox, select, dialog, sheet, dropdown-menu, table, alert, skeleton, card, and form. They follow the shadcn/ui source pattern on the `radix-ui` package, with small inline icons instead of an icon library. `components.json` keeps the shadcn CLI usable. Components added through it must be converted to logical classes and these icons.
- **Domain components:** `DataTable` (loading, empty and error states; sorting; pagination over the F1 `Page`), `RequestStatusBadge`, `PriorityBadge`, `ExceptionBadge` (quote exception, budget overrun, frozen, delegated approval), `Amount`, `DateTime`, and the re-auth dialog and provider.
- **Forms:** `useZodForm(schema)` wires an F1 contract or form schema into React Hook Form. `applyApiError(form.setError, error)` maps server field issues onto fields and puts a generic message on the form (`<FormRootError />`). Zod's default messages are in Arabic.
- **Queries:** `makeQueryClient()` retries reads only on transient errors and never retries mutations. `createQueryKeys('<module>')` gives each module `[module, 'list' | 'detail', …]` keys. `useSession()` reads `/api/auth/me`.
- **Navigation:** `src/lib/navigation.ts` has one entry per module, filtered by the F1 permission catalog (`permissionsOf`) for the UX only. An entry shows "قريبًا" (coming soon) and no link until its phase sets `available: true` and adds `src/app/(app)/<module>/`.

## RTL and Arabic decisions (§17, T-10)

- `<html lang="ar" dir="rtl">`, plus Radix `Direction.Provider dir="rtl"` for keyboard navigation and popover alignment.
- **Logical utilities only** (`ps/pe`, `ms/me`, `start/end`, `text-start/end`, `border-s/e`). The sidebar and sheet sit at the inline start (right), and dialog close buttons at the inline end (left). Directional chevrons flip with `rtl:`.
- **Font:** IBM Plex Sans Arabic (400–700, Arabic and Latin subsets) through `next/font/google`. It's downloaded at build time and served from the app's origin, so there's no runtime request to Google and the CSP stays `font-src 'self'`. It was chosen for matching Arabic and Latin metrics in mixed text (request numbers, amounts, emails). The spec only says "an Arabic font".
- **Numbers and dates:** locale `ar-SA-u-nu-latn-ca-gregory`, which gives Latin digits and the **Gregorian** calendar (plain `ar-SA` defaults to Umm al-Qura), in time zone Asia/Riyadh. Amounts stay F1 `Money` strings. The integer part is grouped with BigInt, so values are never floats. They're shown as `1,234,567.50 ر.س` inside `<bdi dir="ltr">`.

## Security headers (§14.5)

- **CSP** (per request, from `proxy.ts`): `script-src 'self' 'nonce-…' 'strict-dynamic'`, with no `unsafe-inline` for scripts and `unsafe-eval` only under `next dev`. `connect-src`, `font-src`, `img-src` and `default-src` are `'self'`. Also `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, and `upgrade-insecure-requests` on https. `style-src` keeps `'unsafe-inline'` because Radix positions popovers with inline style attributes. Every page is rendered dynamically so the nonce reaches Next.js scripts.
- **Static headers** (`next.config.ts`): HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. `X-Powered-By` is removed.
- `dangerouslySetInnerHTML` is banned by the F0 lint guardrail.
- `src/lib/server/*` (proxy policy and CSP) imports `server-only`: the build fails if a client module ever imports it. Next.js resolves `server-only` itself; Jest maps it to the same empty module.

## Tests

- **Unit (Jest):** the proxy decision table (including loopback-only local mode), the upstream header allowlist, the real `proxy()` function (`src/lib/server/__tests__/proxy.test.ts`: it reproduces Next.js' header-override step to show exactly which headers the API receives, and that spoofed `Host`, `X-Forwarded-For`, `X-Real-IP`, `Forwarded`, `X-Correlation-Id` and `X-Origin-Secret` do not get through), the CSP, the API client (same origin, CSRF fetch, refresh and retry, error conversion, re-auth retry and cancel, the unauthenticated hook, multipart), money and date formatting, navigation filtering, form error mapping, query helpers, and the login return URL.
- **Smoke (Playwright, `e2e/`):** one production build is served by three `next start` instances, with a stub upstream (`e2e/support/stub-api.mjs`) standing in for Railway. The stub enforces the secret header like the real API will, and records what arrived.
  - `production.spec.ts`: `/api/health` is forwarded with the secret, the secret never reaches the client, a spoofed secret is replaced, a spoofed `Host`/`X-Forwarded-For`/`Forwarded`/`X-Correlation-Id` never reaches the stub (whose recorded `Host` is the configured upstream) while cookie and CSRF token still do, the rendered HTML and its scripts never contain the secret, the HttpOnly first-party cookie is set, the CSP and headers are present with no violations, and the gallery returns 404.
  - `preview.spec.ts`: `/api/*` returns 503 `disabled`, and the stub receives **zero** requests even though the variables are present. The shell shows "service unavailable".
  - `local.spec.ts`: RTL assertions and screenshots (shell on desktop and mobile, table, dialog, sheet, dropdown, select, form errors, re-auth dialog), plus the CSRF and re-auth flows end to end.
- **Browsers:** CI installs Playwright Chromium. Locally, set `NAQSH_E2E_BROWSER_CHANNEL=chrome` to use an installed Chrome instead. Screenshots are written to `test-results/`.
- `deployed.spec.ts`: opt-in checks against the real Production and Preview URLs. These are the only tests that prove the live Vercel → Railway path.
- **Slow machines:** the suite's 30-second per-test limit holds in CI. On a low-memory workstation the first page served by each `next start` instance can take longer (static chunks served in 25–30 s were observed), so pass `--timeout=120000` locally if tests time out while the page is still loading.

## Build: webpack, not Turbopack

`dev` and `build` run with `--webpack`, and `next.config.ts` adds a webpack `resolve.extensionAlias` (`.js` → `.ts`, `.tsx`, then `.js`).

- **Why:** the F1 contracts (`packages/contracts`, consumed as TypeScript source through `transpilePackages`) use NodeNext import specifiers such as `./enums.js` for `enums.ts`. Next.js 16 builds with Turbopack by default, and Turbopack has no extension alias: the first build failed with "Module not found: Can't resolve './enums.js'". Changing F1's specifiers would be a contract-package change outside F4, so the app builds with webpack instead.
- **Scope:** only `apps/web` (its `next.config.ts` and scripts). F1 is unchanged. Real `.js` files still resolve through the fallback. The alias applies to every module webpack resolves, so a package that shipped `foo.ts` next to `foo.js` would resolve to the `.ts` file. No current dependency does, and such a case would fail the build rather than change behaviour silently.
- **Consistency:** `dev`, `build`, CI (`pnpm --filter @naqsh/web build`), Playwright (`next start` on that build) and Vercel (`vercel.json` `buildCommand: pnpm run build`) all use the same webpack path.
- **Cost and follow-up:** webpack is slower and uses more memory than Turbopack. Revisit when Turbopack supports extension aliases, or if F1 ever ships compiled output.

## Pull requests and ordering

The owner approved keeping F0-owned shared files out of the F4 PR (§23.2 rule 3). They are in a separate, stacked PR from branch `chore/web-shared-tooling`, based on this branch:

| Shared file                                                     | Change                                                                    | Needed by                                                |
| --------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- |
| `.github/workflows/ci.yml`                                      | New `web` job: production build + Playwright smoke tests                  | Runs F4's `build` and `test:e2e` scripts, so it needs F4 |
| `eslint.config.mjs`, root `package.json`, `pnpm-workspace.yaml` | `eslint-plugin-react-hooks` (catalog pin + rules for `apps/web`)          | Independent of F4                                        |
| `.gitignore`, `.prettierignore`                                 | Ignore `next-env.d.ts`, `playwright-report/`, `test-results/`, `.vercel/` | Independent of F4                                        |
| `pnpm-lock.yaml`                                                | Root importer gains `eslint-plugin-react-hooks`                           | Follows the files above                                  |

F4 does not depend on the shared PR: it builds, lints, typechecks and tests on `main`'s shared configuration. Two local conveniences arrive only with the shared PR. Until then, `next-env.d.ts` (generated by `typecheck`) and Playwright output show up as untracked files, and `format:check` reports `next-env.d.ts` if it exists.

**Order:** merge F4 first, then the shared PR. After F4 merges, update `chore/web-shared-tooling` by merging `main` into it (no force-push), retarget its PR to `main`, regenerate the lockfile if `main` moved, and let CI run. F2 (PR #4) and F5 (PR #3) also change `pnpm-lock.yaml`, so whichever of these merges later needs its lockfile regenerated (`pnpm install --lockfile-only`) and its checks re-run.

## Deferred to the Deployment phase

The owner deferred deployment acceptance to the Deployment phase. None of these has been performed, and none counts as passed:

- Deploy to Vercel (Hobby; no plan change), confirming Vercel runs `pnpm run build` (webpack) from `vercel.json`.
- Deployment Protection set to Preview deployments only, so the production `*.vercel.app` URL is public (readiness §8; still `all_except_custom_domains`).
- `NAQSH_API_ORIGIN` and `NAQSH_ORIGIN_SECRET` defined for the Production environment only, the secret marked Sensitive.
- `VERCEL_ENV` visible to the proxy at runtime (Production forwards; Preview answers 503).
- Vercel → Railway: `/api/health` through the real rewrite (an F4 acceptance criterion; needs F2 deployed). Also check the headers Railway actually receives: `Host` is the Railway host, `X-Origin-Secret` is present, `X-Forwarded-For` is the real client address (Vercel overwrites a client-sent `x-real-ip`), and no client `X-Forwarded-For` passes through.
- Real Preview isolation: `test:e2e:deployed` against a Preview URL (401/403 behind protection, or 503 `disabled` with a bypass token).
- Production health check and the §18.2 post-deploy smoke tests.
- CSP on the deployed origin: header present over https with `upgrade-insecure-requests`, no violations in the browser console.
- Request-body limits through the proxy and the 5 MB upload, plus the cross-browser session/CSRF check (T-05; owned by F3, which also decides on the §14.4 upload-token fallback).

## Verification (local, F4)

Local checks only. They prove the build and the proxy, CSP and RTL behaviour against a stub upstream, not the deployed Vercel → Railway path.

| Check                                              | Result                                                                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                   | Passed                                                                                                                    |
| `pnpm --filter @naqsh/web build` (webpack)         | Passed: compiled, TypeScript checked, 3 dynamic routes + proxy                                                            |
| Client bundle scan (`.next/static`, 52 files)      | No secret, no `NAQSH_*` variable name, no proxy or CSP code                                                               |
| Playwright `production` project (9 tests)          | 9 passed                                                                                                                  |
| Playwright `preview` project (2 tests)             | 2 passed with `--timeout=120000` (at 30 s the shell test timed out while static files loaded slowly on this machine)      |
| Playwright `local` project (11 tests, screenshots) | 11 passed; RTL screenshots reviewed (shell desktop and mobile, table, pagination, dialog, sheet, dropdown, select, forms) |

The consolidated format, lint, typecheck and unit-test results are recorded in the pull request.

## Known limitations and deferred review findings

- **L1** Production mode accepts an `http://` loopback origin. It's needed by the production-mode Playwright run against the local stub and is unreachable on Vercel.
- **L2** `style-src 'unsafe-inline'` stays: Radix positions popovers with inline style attributes, which nonces cannot cover. Scripts are nonce-only.
- **L4** The `X-CSRF-Token` header name is defined here, not in F1 contracts. F3 must read the same header, or a Schema Change PR can add the constant to `@naqsh/contracts`.
- **L5** The proxy's own 503/404 bodies carry an English `message`. The client never shows server text (it shows the Arabic message for the code), so this is left as is.
- **L6** A wrong origin secret makes the API answer 403 `FORBIDDEN`, which the UI shows as "no permission". That's F2 behaviour, out of F4 scope.
- The default list order (priority, then oldest waiting; D-12) and the AI placeholders behind flags (§17) are not part of this shared layer. Module phases and the AI phases own them.
- Until F3 ships `/api/auth/me` and `/login`, a deployed shell gets 401 from F2's placeholder route and redirects to a `/login` page that does not exist yet.
