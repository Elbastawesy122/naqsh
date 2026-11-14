# n8n workflows: `n8n/workflows`

| Item           | Value                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner phase(s) | N1 (framework and WF-01); then each workflow's phase: N2 (WF-02..04), AI1 (ai-reference), AG1 (WF-05), AG2 (WF-06), AG3 (WF-07), AG4 (WF-08) |
| Spec           | §12, §16.4, §18.2, §23.2                                                                                                                     |
| Status         | **Empty.** F0 created this folder to fix ownership. There's no implementation yet.                                                           |

Workflows WF-01..WF-08 stored as exported JSON files and imported into a pinned n8n version (§18.2). CI parses every `*.json` file here (`pnpm check:n8n-workflows`). There are no workflows yet.
