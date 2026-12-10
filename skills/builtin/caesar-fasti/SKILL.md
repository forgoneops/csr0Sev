---
name: caesar-fasti
description: "Fasti (the calendar of days and duties): use when asked what is on this week, to plan the day or the period, or to set, update or review goals by week, month, quarter or year. Works on the Business goals. Triggers: fasti, cele, cel na tydzien, plan dnia, przeglad tygodnia."
---

# Fasti (goals by period)

Evolved keeps goals in the Business module (`modules/caesar-business/`). There is no automatic review, carry-forward or day-level planner; do the review yourself and ask the owner before changing anything.

## Model
- A goal has a `title`, a `horizon` (`weekly`, `monthly`, `quarterly`, `yearly`), a `status` (`active`, `done`, `paused`), `progress` (a number) and optional `milestones`.
- Read: `GET /api/business` (goals are in the page data). Create: `POST /api/business/goals`. Change: `PATCH /api/business/goals/:id`. Remove: `DELETE /api/business/goals/:id`. All writes are owner only.

## Method
- "What is my week": list the active goals with horizon `weekly`, then the larger horizons they serve. Say what has no milestones.
- Plan a period: propose a few goals (keep it small, three or fewer per week) and create them only after the owner agrees.
- Review: for each active goal say what moved, what is stuck, and what you would pause or carry on. Do not set a goal to `done` without evidence you can cite (see `caesar-ledger`); to carry one forward, propose a new goal for the next period and leave the old one for the owner to close.

## Not available
Day and nested horizons, check-ins, measures, assumptions, the Sunday or month-end review card.
