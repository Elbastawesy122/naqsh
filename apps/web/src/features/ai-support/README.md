# Web feature: `ai-support`

| Item           | Value                                              |
| -------------- | -------------------------------------------------- |
| Owner phase(s) | AI1                                                |
| Spec           | §13.2, §16.4, §17, §23.2; CFG-14, ND-18            |
| Status         | AI1: Admin screen for capability switches and caps |

Frontend feature folder for the `ai-support` module: UI only, no business logic (§17).

- `/admin/ai` (`ai-settings-page.tsx`, permission `ai.manage_capabilities`, Admin): the four
  capabilities with their state (or the reason they can't run), caps (daily / monthly runs, monthly
  USD cost) and usage. A change needs a reason and step-up MFA and is audited by the API.
- Everything is off by default. While the deployment's AI release gate is closed (I5: EX-13, EX-18)
  the screen says so and the enable box is disabled; the API refuses it regardless.
- Capability screens (suggestion review, the assistant) arrive with AG1–AG4.
