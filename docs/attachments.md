# B2: Attachments & File Security (verification record)

| Item   | Value                                                                                                        |
| ------ | ------------------------------------------------------------------------------------------------------------ |
| Spec   | `Procurement-System-Analysis-Updated.md` §23.6 (B2), §8.3, §10.1–§10.4, §14.4; D-31, D-33, D-34, D-51, ND-22 |
| Branch | `phase/b2-attachments`                                                                                       |
| Rule   | Verified facts only. No secrets.                                                                             |

## 1. Scope delivered

| Spec item                | Where                                                     | Notes                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Allowed types by content | `modules/attachments/file-inspection.ts`                  | PDF, DOCX, XLSX, JPG, PNG (CFG-03) identified by magic bytes; the extension must agree. Legacy DOC/XLS (OLE), executables and other archives refused.                                                                                                                                                                                                         |
| OOXML macros and objects | `file-inspection.ts`, `zip.ts`                            | Central-directory reader (no extraction to disk). Refuses `vbaProject.bin`/`vbaData.xml`, macro-enabled content types, ActiveX, and embedded objects other than Office documents and images (e.g. `oleObject*.bin`, executables). ZIP64/encrypted entries refused.                                                                                            |
| PDF active content       | `file-inspection.ts`                                      | Refuses `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile(s)`, `/RichMedia`, `/XFA` — also with `#xx`-escaped names and inside compressed object streams (`/ObjStm`, inflated with a 50 MB cap). Encrypted PDFs are refused (their objects can't be inspected). Stream bodies (images, fonts) are not read as syntax, so binary data can't cause false matches. |
| Size and images          | `file-inspection.ts`, `multipart.ts`                      | 1 byte to CFG-03 (≤ 5 MB, also a DB CHECK). The body is read with a hard cap (5 MB + 64 KB envelope) before parsing. Images: ≤ 10,000 px per side and ≤ 50 MP.                                                                                                                                                                                                |
| Names and keys           | `sanitizeFileName`, `attachments/{uuid}`                  | Original name (base name only, control and bidi-override characters removed) in the DB only; random storage key.                                                                                                                                                                                                                                              |
| SHA-256, scan status     | `attachments.service.ts`                                  | SHA-256 of the stored bytes; `scan_status = NOT_SCANNED` (ClamAV deferred, D-33).                                                                                                                                                                                                                                                                             |
| Storage                  | `core/storage`                                            | `ObjectStorage` with PUT/GET/HEAD only — **no delete operation exists** (§10.4). S3-compatible client with SigV4 (verified against the AWS reference signature) for the private Railway bucket; `If-None-Match: *` on PUT. Filesystem driver for development/tests; refused in production.                                                                    |
| Upload                   | `POST /api/requests/{no}/attachments` (multipart)         | Requester only, request in `DRAFT`/`REJECTED` (row lock). Categories `QUOTATION`, `EXCEPTION_SUPPORT`, `SUPPORTING`. Audited `attachment.uploaded`; outbox `attachment.accepted` (no content, no name).                                                                                                                                                       |
| Download                 | `GET /api/attachments/{id}/download`                      | Session + request scope + §8.3 matrix; else 404. `Content-Disposition: attachment` (RFC 6266 UTF-8 name), `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `CSP: default-src 'none'; sandbox`. Audited `attachment.downloaded`.                                                                                                         |
| Viewing matrix (§8.3)    | `canViewAttachments`                                      | Requester always; before submission (`DRAFT`) nobody else; after: PM of the project, Finance, CEO, Deputy CEO, Senior Management, Auditor; **Admin never**.                                                                                                                                                                                                   |
| Void and replace         | `POST /api/attachments/{id}/void`, `/replace`             | Reason required to void. Replace stores the new file, marks the original `REPLACED` with `replaced_by_id`; the original stays listed, downloadable and in the bucket. Both audited.                                                                                                                                                                           |
| Quote counting           | `countQuotations`, `attachmentFactsOf`                    | Active, accepted `QUOTATION` attachments; facts for F5 `evaluateQuoteRequirement` at C1 submission.                                                                                                                                                                                                                                                           |
| Panel component          | `apps/web/src/features/attachments/attachments-panel.tsx` | List/upload/replace/void panel, mounted on the request details page (assembled ahead of I1, since it does not depend on C1; shown to the viewers §8.3 allows). CI: a real browser upload at 375 px (`responsive.yml`, interaction `attachment-upload`).                                                                                                       |

## 2. Acceptance criteria (§23.6 B2)

| Criterion                                        | Result                    | Evidence                                                                                                                                        |
| ------------------------------------------------ | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Scenario 16 in every case                        | **Pass**                  | Unit (`file-inspection.test.ts`, synthetic samples) and HTTP (`attachments.db.test.ts`): fake extension, macro, PDF with JavaScript, oversize   |
| A user from another project is refused           | **Pass**                  | PM of another project and Admin → 404; Finance/Auditor/project PM only after submission                                                         |
| Replacing keeps the original                     | **Pass**                  | Original `REPLACED`, linked, still downloadable, object still stored                                                                            |
| No delete operation on the bucket                | **Pass**                  | Storage interface has no delete (unit test asserts its methods); no DELETE route (404)                                                          |
| A 5 MB upload works through the approved F3 path | **Pass (API)** / **T-05** | Exactly 5 MB accepted, 5 MB + 1 byte refused, by the API. The browser → Vercel rewrite → Railway leg is **T-05 (OD-2)**, verified at deployment |

## 3. Verification (local)

`lint`, `typecheck` (api, web), api unit tests (496, incl. 26 new), web unit tests: **Pass**. `test:db` B2 suite: **8 passed**. Web build and Playwright: run in CI.

## 4. Deployment notes

Set `STORAGE_DRIVER=s3` and the `files` bucket's endpoint and credentials as Railway variables (`STORAGE_ENDPOINT`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`; `STORAGE_REGION` and `STORAGE_FORCE_PATH_STYLE` as the bucket requires). The API refuses to start in production without them. Verify a PUT/GET round trip against the real bucket during deployment.

## T-05 result and the §14.4 upload fallback (2026-11-17)

Measured on production (`naqsh-sand.vercel.app`, Vercel Hobby). A 1 MB multipart POST through the
same-origin rewrite reached the API (401 without a session). **4.4 MB and larger got `413
FUNCTION_PAYLOAD_TOO_LARGE` from Vercel**, so the 5 MB limit (CFG-03) can't go through the rewrite.
§14.4 defines the fallback for exactly this case, and it is implemented:

| Step                                                                                         | Detail                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/requests/{no}/attachments/upload-token` (or `/api/attachments/{id}/upload-token`) | Same origin, session + CSRF, `requests.manage_own`. Returns a 5-minute, **single-use** HMAC token bound to the session, user, operation and target, plus `uploadUrl`                                                                                                                                           |
| `POST {API}/uploads/v1/requests/{no}/attachments` (or `/attachments/{id}/replace`)           | Railway origin. `X-Upload-Token` header, **no cookie**. CORS for `APP_ORIGINS` only and these two paths only. The bound session is re-loaded from the DB (revoked, idle or disabled = 401) and must be MFA-complete. Then the unchanged B2 upload/replace runs: type, magic bytes, active content, 5 MB, scope |
| Web                                                                                          | `uploadWithToken` posts directly when `uploadUrl` is set; `connect-src` adds only `NAQSH_API_ORIGIN` (https, bare origin)                                                                                                                                                                                      |

Without `UPLOAD_PUBLIC_ORIGIN` (local development) the token response has `uploadUrl: null` and the
browser uses the same-origin endpoint. Tests: `direct-upload.db.test.ts` (4.9 MB upload, single use,
wrong target, forged token, revoked session, executable refused, CORS). OD-2 is answered by this
measurement. The remaining T-05 item is the owner's cross-browser check (Chrome/Safari/Firefox) of
sign-in and a 5 MB upload.
