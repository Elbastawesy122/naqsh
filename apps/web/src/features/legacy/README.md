# Web feature: `legacy`

| Item           | Value                                                                  |
| -------------- | ---------------------------------------------------------------------- |
| Owner phase(s) | D2                                                                     |
| Spec           | §16.4, §17, §20.1, §20.2, §23.2; D-14, D-54, D-55, ND-27, ND-28, ND-31 |
| Status         | Read-only review screens implemented                                   |

Frontend feature folder for the `legacy` module: UI only, no business logic (§17).

- `/legacy` (`legacy-page.tsx`): the import batch identity (row count, normalized total, import time,
  source file name and SHA-256), and the historical requests filtered by flag, import-time
  verification status and old request number. The "تكرار محتمل" filter lists both rows of every
  suspected duplicate pair for manual review (D-14). It shows a plain notice when nothing was
  imported in this environment (the production demo holds no real data).
- `/legacy/{id}` (`legacy-detail.tsx`): the source row exactly as imported (`raw`), the original
  amount text beside the normalized amount and its note, the flags, and the review notes. The
  shown status is that of the latest note that set one, else the import-time status (the imported
  row is immutable).
- The Auditor (`legacy.add_review_notes`) adds notes. Notes are append-only and audited by the
  API. WhatsApp evidence fields (message time, sender as shown, excerpt ≤ 500) appear only when
  the API reports `evidenceEnabled` (EX-12 cleared). The API enforces this regardless of the UI.
- There's no import button. The import is an operational command (`apps/api` legacy module) run
  against the approved EX-10 file.

Access (`legacy.read`): Finance Manager, CEO, Deputy CEO, Senior Management, Auditor. The menu entry
is hidden for other roles, and the API enforces the permission either way.
