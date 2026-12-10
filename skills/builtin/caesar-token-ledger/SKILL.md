---
name: caesar-token-ledger
description: "Use when you need token and cost numbers for agent turns in CAESAR, per connector or per model, or when extending Operations Spend. Triggers: tokeny, zuzycie, usage, koszt tury, budget, ile zuzylismy."
---

# Token numbers: measured vs estimated

Spend is recorded in Operations (`core/operations/src/spend.ts`). A record holds `connectorId`, `modelId`, `inputTokens`, `outputTokens`, `costUsd` and `recordedAt`. Tests: `core/operations/test/operations.test.ts`.

## Read it
`GET /api/operations/spend` returns `summary` (today, week, month, budget, alert, `byConnector`) and `recent` records. The Operations spend view shows the same.

## Rules
1. **Measured vs estimated stays labelled.** A record that arrived with `costUsd` is reported cost. Without it, cost is estimated from per-million-token rates. Never present an estimate as a measured number.
2. Report token and cost values only where a record exists, and name the connector. A runtime that reports no tokens has no numbers: say that, do not fill in a figure.
3. Rate-limit or plan-window percentages are not tokens; do not add them to a token sum.
4. Budget (`PUT /api/operations/spend/budget`) is the owner's call. Alerts are `ok`, `warning` or `exceeded`.
5. Where the rows are stored is decided in `spend.ts`; read it there instead of assuming. Durable rules and reasons go in the current plan or handoff under `docs/`.
