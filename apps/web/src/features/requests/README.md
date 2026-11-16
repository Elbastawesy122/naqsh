# Web feature: `requests`

| Item           | Value                                            |
| -------------- | ------------------------------------------------ |
| Owner phase(s) | B1                                               |
| Spec           | §5.4, §6.1–§6.4, §16.4, §17, §23.2               |
| Status         | B1 implemented (see `docs/purchase-requests.md`) |

Frontend feature folder for the `requests` module: UI only, no business logic (§17). Totals shown
while editing are a preview; the API computes and stores every amount.

| File                    | Route                                  | Purpose                                                   |
| ----------------------- | -------------------------------------- | --------------------------------------------------------- |
| `requests-page.tsx`     | `/requests`                            | Scoped list, ordered by priority then age (D-12)          |
| `request-form.tsx`      | `/requests/new`, `/requests/{no}/edit` | Draft create/edit (DRAFT and REJECTED only)               |
| `request-detail.tsx`    | `/requests/{no}`                       | Details, cancel, "new request from this one" (supersedes) |
| `review-flags-page.tsx` | `/review-flags`                        | Finance review of split/duplicate/related alerts (§5.4)   |
| `request-shared.ts`     | —                                      | Query keys, DTO types, total preview, flag labels         |

The details page leaves two slots that I1 fills (§23.2 rule 5): `request-attachments` (B2) and
`request-approvals` (C1).
