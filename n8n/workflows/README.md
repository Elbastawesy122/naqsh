# n8n workflows: `n8n/workflows`

| Item           | Value                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner phase(s) | N1 (framework and WF-01); then each workflow's phase: N2 (WF-02..04), AI1 (ai-reference), AG1 (WF-05), AG2 (WF-06), AG3 (WF-07), AG4 (WF-08) |
| Spec           | §12, §13, §16.4, §18.2, §23.2                                                                                                                |
| Status         | WF-01..04 live (N1, N2). `ai-reference.json` (AI1) is a reference only and is never deployed                                                 |

Exported JSON generated from `n8n/src` (`node n8n/build.mjs`). CI checks every `*.json` file here equals that output and holds no secrets or instance ids (`pnpm check:n8n-workflows`).

| File                                 | Workflow                            | Deployed by `n8n/deploy.mjs` |
| ------------------------------------ | ----------------------------------- | ---------------------------- |
| `wf-01-notification-dispatcher.json` | Naqsh WF-01 Notification Dispatcher | Yes (active)                 |
| `wf-02-periodic-reports.json`        | Naqsh WF-02 Periodic Reports        | Yes (active)                 |
| `wf-03-exceptions-monitor.json`      | Naqsh WF-03 Exceptions Monitor      | Yes (active)                 |
| `wf-04-error-handler.json`           | Naqsh WF-04 Error Handler           | Yes (active)                 |
| `ai-reference.json`                  | Naqsh AI Reference (not deployed)   | **No**: `docs/ai-support.md` |
