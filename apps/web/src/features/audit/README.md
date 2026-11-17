# Web feature: `audit`

| Item           | Value                                                                     |
| -------------- | ------------------------------------------------------------------------- |
| Owner phase(s) | D1                                                                        |
| Spec           | §16.4, §17, §23.2                                                         |
| Status         | D1: `audit-page.tsx` at `/audit` (viewer, verification, protected export) |

Frontend feature folder for the `audit` module: UI only, no business logic (§17). Components that appear inside a page owned by another module are built standalone and assembled in I1 (§23.2 rule 5).
