---
name: caesar-computus
description: "Use when the owner asks what the agents cost, how many tokens went where, or whether spend is inside budget: read Operations Spend (today, week, month, per connector, budget alert) and report it without overclaiming."
---

# Computus: reading Operations Spend

Spend lives in Operations. Source: `core/operations/src/spend.ts`; routes in `core/operations/src/index.ts`; tests in `core/operations/test/operations.test.ts`.

## What it holds
Records of `{ connectorId, modelId, inputTokens, outputTokens, costUsd, recordedAt }`. Nothing leaves the machine.

## Read it
- `GET /api/operations/spend?limit=50` returns `summary` and `recent` records (limit up to 500).
- `summary`: `todayUsd`, `weekUsd`, `monthUsd`, PLN equivalents, `monthlyBudgetUsd`, `budgetUsedPercent`, `alert` (`ok`, `warning`, `exceeded`) and `byConnector` (tokens, cost, calls).
- `PUT /api/operations/spend/budget {monthlyBudgetUsd}` sets the monthly budget (`null` clears it). Change it only when the owner asks.

## Rules
1. **Cost is an estimate unless the record carried it.** When a record has no `costUsd`, it is computed from per-million-token rates (local models are free, unknown cloud models use a fallback rate). Say "would have cost per token", never "you spent". It is not a bill.
2. Do not claim hours saved or that a plan paid off: Spend measures tokens and estimated cost only.
3. Report the figure with its window (today, week, month) and the connector it belongs to. Do not sum windows.
4. Do not call `POST /api/operations/spend/record` to make numbers look right.
