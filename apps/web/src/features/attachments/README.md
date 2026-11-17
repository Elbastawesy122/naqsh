# Web feature: `attachments`

| Item           | Value                                                                              |
| -------------- | ---------------------------------------------------------------------------------- |
| Owner phase(s) | B2                                                                                 |
| Spec           | §16.4, §17, §23.2                                                                  |
| Status         | B2: `attachments-panel.tsx` (standalone; I1 mounts it in the request details slot) |

Frontend feature folder for the `attachments` module: UI only, no business logic (§17). Components that appear inside a page owned by another module are built standalone and assembled in I1 (§23.2 rule 5).
