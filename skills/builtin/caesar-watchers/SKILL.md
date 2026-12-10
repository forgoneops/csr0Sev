---
name: caesar-watchers
description: Set up and manage scheduled jobs in the Evolved scheduler that run an agent prompt on an interval. Use when asked to run something every day or every N minutes, or to check something regularly. Triggers: schedule, job, codziennie, co godzine, cron, uruchom regularnie.
---

# Scheduled jobs

Evolved has no page, file or event watchers. What exists is the harness scheduler: a job runs a prompt on a schedule through a connector. The shell loads the scheduler but never calls `tick()`, so jobs do not run automatically; use run now. Code: `core/harness/src/scheduler.ts`.

## API
- `GET /api/harness/jobs` list jobs.
- `POST /api/harness/jobs {name, schedule, intervalMs, prompt, connectorId?, enabled?, budgetTokens?}` create one.
- `PATCH` / `DELETE /api/harness/jobs/:id` change or remove.
- `POST /api/harness/jobs/:id/run` run manually; `GET /api/harness/jobs/:id/runs` see past runs.

The panel for these is in Operations.

## Good jobs
- Name what it is for ("Summarise new Inbox notes"), not how it works.
- One clear sentence in the prompt. Set a token budget.
- A job spends tokens each run, so keep the interval as long as the task allows.
- If the thing you want needs a page or file change detector, say that Evolved does not have one and offer a scheduled check the agent does by hand.
- Creating or enabling a job is the operator's decision. Do not do it unasked.
