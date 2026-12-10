---
name: caesar-model-providers
description: "Use when the operator wants to choose, change or check which model an agent or chat uses, asks why a chat is on a different model, or a chat fails because a model is no longer offered. Also: 'jaki model', 'zmien model', 'dostawcy modeli', connectors."
---

# Models and connectors

A model belongs to a connector (a runtime such as a CLI agent or an API provider). The chat session picks the connector, model and effort. Source: `core/chat/src/http.ts`, `core/chat/src/runtime.ts`, `core/connectors/`.

## What you can do
- `GET /api/connectors` lists connectors and the models each one really offers.
- Create a chat with a chosen connector and model: `POST /api/chat/sessions`.
- Change a running chat: `PATCH /api/chat/sessions/:id` with `modelId` and/or `effort` (`low`, `medium`, `high`). If you change the connector without a model and the current model is not offered there, the session falls back to a model the new connector lists.

## Rules
1. **A vanished model is a plain error, not a guess.** If a chat fails because its model is gone, report the error the connector returned, show the models it lists now, and let the operator pick. Do not swap silently.
2. Pick from the list; never type a model id by hand.
3. A session change affects that chat only. It does not edit the connector's own config files.
4. An empty model list usually means the connector is not signed in or still starting. Say so.
5. Works the same on desktop and mobile.
