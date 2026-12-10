---
name: caesar-scriptorium
description: "Use when working on or explaining how the owner edits Markdown notes in the vault: Tabularium and the Brain note API, owner writes vs agent proposals, touch-friendly editing."
---

# Scriptorium (notes in Tabularium)

The owner reads and edits vault notes in Tabularium (`core/shell-screen/src/tabularium.ts`), on the Brain core (`core/brain/`). There is no separate editor app.

## How notes are written
- The owner saves with `PUT /api/brain/note`; the vault signs it as the owner. Read with `GET /api/brain/note`, list or search with `GET /api/brain/notes?q=`, links with `GET /api/brain/links`.
- Agents never write owner notes. They use `brain_propose` (a full new version, with a base hash); the owner accepts or rejects it in Tabularium (`/api/brain/proposals`). A stale base ends as `conflict`, not an overwrite.
- Agents write directly only to their own folder, `Inbox/`, `Daily/` or a note under a timed owner grant.

## Rules
1. It writes only what the owner types or a button inserts. Never save, reformat or "fix" a note on open.
2. Everything has a tap target; no hover-only or shortcut-only function. Check against the real Tabularium UI on a phone width.
3. One data path: the Brain API. No second store.
4. Do not add features the Brain spec does not list (rename, file tree, add-ons) without writing the spec first.

## Files
`core/shell-screen/src/tabularium.ts`, `tabularium.css`; tests `core/shell-screen/test/tabularium.test.ts`, `core/brain/test/`.
