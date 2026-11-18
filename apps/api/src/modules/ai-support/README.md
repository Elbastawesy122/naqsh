# API module: `ai-support`

| Item           | Value                                                                                |
| -------------- | ------------------------------------------------------------------------------------ |
| Owner phase(s) | AI1 (foundation); AG1–AG4 add the capabilities                                       |
| Responsibility | AI switches and caps, budget controller, run and suggestion records, assistant token |
| Spec           | §13.1–13.2, §16.2, §23.2; CFG-14, ND-16, ND-18                                       |
| Status         | AI1 implemented: `docs/ai-support.md`. Everything off; release gate closed           |

Rules:

- Only the owner phase(s) change files in this folder (§23.2 rule 2).
- The public surface is `index.ts`. Other modules never import internal files (§16.1).
- The backend never calls a model and nothing here changes business data. Runs are stored as
  numbers only; model output is stored only as a schema-valid suggestion.
