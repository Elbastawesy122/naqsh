# Web routes: `apps/web/src/app`

| Item           | Value                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Owner phase(s) | F4 (root layout, `(app)` shell layout, home, error pages, dev gallery); each module phase owns its own route folder |
| Spec           | §16.4, §17, §23.2                                                                                                   |
| Status         | F4 foundation implemented. No module screens yet.                                                                   |

Every module route goes in the `(app)` group, `src/app/(app)/<module>/`, so it gets the shared shell (sidebar, header, session guard). When a module ships its first screen, set `available: true` on its entry in `src/lib/navigation.ts`.

`dev/ui-gallery` is the component gallery for RTL review (T-10). It is served locally and in Preview, and returns 404 in Production.
