# Shared UI components: `apps/web/src/components/ui`

| Item           | Value                                                                    |
| -------------- | ------------------------------------------------------------------------ |
| Owner phase(s) | F4                                                                       |
| Spec           | §16.4, §17, §23.2, T-10                                                  |
| Status         | Implemented in F4. Shared and frozen: change it in a small, separate PR. |

These are shadcn/ui-pattern primitives on `radix-ui`, verified right-to-left by `e2e/local.spec.ts` with screenshots:

- **Primitives:** button, badge, input/textarea, label, checkbox, select, dialog, sheet, dropdown-menu, table, alert, skeleton, card, form, icons.
- **Domain:** `data-table`, `status-badges` (status, priority, exceptions), `amount`, `date-time`, `reauth-dialog`.

Rules:

- Use logical classes only (`ps/pe`, `ms/me`, `start/end`, `text-start/end`, `border-s/e`), never `left`/`right` for direction.
- Every badge carries text; colour is never the only signal.
- Show money only through `<Amount>` and timestamps only through `<DateTime>`.
- Components added with the shadcn CLI must be converted to logical classes and `./icons` before merging.
