---
name: caesar-goal-tracking
description: "Use when the operator talks about goals over time: a week, month or quarter plan, progress, what slipped, or asks for a review of the goals. Reads and updates Business goals. Triggers: goals, cele, cel na tydzien, kwartal, progress, goal review, what slipped."
---

# Goals in Business

Goals live in the Business module (`modules/caesar-business/`, page Business). A goal has `title`, `horizon` (`weekly`, `monthly`, `quarterly`, `yearly`), `progress`, `status` (`active`, `done`, `paused`), `milestones` (each done or not) and `updatedAt`. Business does not track check-ins, measures or assumptions.

## Read first
`GET /api/business` returns the page with `goals`, sourced figures, finances and the setup checklist.

## Review on request
Read the goals. Say plainly: what is moving, what is stalled (an active goal with no progress and open milestones), what is paused, and the one next step. **Read only: you propose, the operator decides.** Use calendar, inbox or other context only if the operator allows it.

## Operate (only when asked)
- Create: `POST /api/business/goals`. Change: `PATCH /api/business/goals/:id` (progress, status, milestones). Remove: `DELETE /api/business/goals/:id`.
- Business figures: `POST /api/business/figures` keeps the source with each number.

## Rules
1. A figure names its source; a number without a source is the operator's own.
2. Do not invent progress or milestones to make a goal look on track. Do not mark a goal done without the operator saying so.
3. Same functions on desktop and phone: every action is a visible button.
4. Logic lives in `modules/caesar-business/src/`; extend its tests in `modules/caesar-business/test/`.
