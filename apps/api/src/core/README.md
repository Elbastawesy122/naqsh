# API core: `apps/api/src/core`

| Item           | Value                                                                              |
| -------------- | ---------------------------------------------------------------------------------- |
| Owner phase(s) | F2                                                                                 |
| Spec           | §16.2, §23.2                                                                       |
| Status         | **Empty.** F0 created this folder to fix ownership. There's no implementation yet. |

Configuration, database access, errors, authorization/scope helpers, audit writer, outbox writer, scheduler (`pg_advisory_lock`), admin requests, configurable settings, route registry. Frozen after F2. Later changes go through a Schema Change PR.
