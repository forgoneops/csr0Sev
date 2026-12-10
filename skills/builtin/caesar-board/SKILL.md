---
name: caesar-board
description: "Use when adding or reading CAESAR Board items (tasks, sticky notes, agent runs, orders), dispatching an order, stopping a run, or reviewing another agent's work with evidence."
---

# Board

Module `caesar-board` (`modules/caesar-board/src/index.ts`). The Board holds owner tasks, agent runs with a shared Stop (a status change), sticky notes, reminders, a whiteboard and orders. Check the module is enabled with `GET /api/modules`.

## API (`core/shell-screen/src/slice6-api.ts`)
- `GET /api/board`: the full state, plus `executorConnected`. Read it fresh before claiming any status.
- `POST /api/board/tasks {title, assignee?}`; `PATCH /api/board/tasks/:id {title?, status?, assignee?}`. Status is `todo`, `in_progress`, `done` or `blocked`.
- `POST /api/board/notes {text, color?}`: a sticky note.
- `POST /api/board/runs {label, agentId, machine?}` registers a run; `POST /api/board/runs/:id/stop` marks it stopped in Board state (the shell supplies no stop callback, so this does not halt execution). Run completion comes only from the trusted executor, never from an HTTP body.
- `POST /api/board/orders {title, targetAgent?, payload?}` creates an order; `POST /api/board/orders/:id/dispatch` tries to send it. The shipped shell has no executor: orders stay queued and dispatch answers 503 `executor_not_connected`; say so, do not retry around it.
- Mutating calls are owner only (403 otherwise). Errors come as `{ error }`.

## Rules
- Write items in plain language, one short line, understandable without context. Keep IDs secondary.
- Before creating work, read the board and check for overlapping scope, not just matching titles. Reuse or link instead of duplicating.
- Never print, paste or store a token or credential.
- Before assigning to a crew member, check `GET /api/crew` and confirm they are ready. Do not hand-edit crew files.
- After any mutation, make a fresh `GET /api/board` read before claiming the result. A mutation response can be stale; if the fresh read disagrees, report what you see.
- Run state-changing calls and their confirming reads one after another, not in parallel.
- Ordered, multi-step work with approval gates belongs in a Mission (`/api/missions`), not in Board tasks. Do not assume a dependency written in a task title is enforced.

## Reviewing someone else's work
- Never verify your own work. Inspect the named acceptance source and each evidence artifact, then rerun the relevant checks yourself. A submitter's test summary or measurement is a lead, not evidence.
- Map each acceptance criterion to observed evidence. Passing tests do not stand in for visual or interaction criteria; compare captures against the required viewport, theme and language.
- Evidence must be observable: a URL, run ID, commit SHA that exists in this checkout, a file path, a screenshot. Check that claimed files are tracked by the named commit.
- If evidence is partial, say PARTIAL, name the uncovered criteria, and open a follow-up that actually implements the gap. A QA step does not implement missing behaviour.
- Distinguish "nothing was submitted" from "nothing exists". Do not call a local filename search proof of absence.
- If a required check runs and fails, record the fresh result and open a remediation task; do not treat having run it as a pass.
