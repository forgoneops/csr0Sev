---
name: caesar-brain-import
description: "Use when the operator wants to bring existing notes or agent history into the second brain: a folder of Markdown notes (Obsidian, Notion export) or data from locally detected agents. Triggers: import, importuj notatki, Obsidian, Notion export, historia sesji, przenies do Brain, migration."
---

# Importing into the second brain (Setup migration)

Import runs through Setup migration. It is proposal-based: nothing lands in the Brain until the operator accepts it.

## The flow (always this order)
1. `GET /api/setup/migration/sources` lists what Setup detected (Claude Code, Codex, Hermes, Ollama, OpenCode) plus any Markdown folders the operator added.
2. `POST /api/setup/migration/preview` reads the chosen source read-only and returns the items, with secrets scrubbed. It writes nothing.
3. `POST /api/setup/migration/apply` sends the items the operator selected to the Brain as proposals under `imported/`. Review them like any other proposal.

Code: `core/setup/src/migration.ts`, tests in `core/setup/test/`.

## Rules (hard)
1. **Operator decides.** Show the preview and let the operator pick what to apply. Never apply on their behalf without a yes.
2. The source folder is read, never changed. Do not make a second copy of the operator's own vault.
3. Secrets are scrubbed in the preview. If something still looks like a credential, say so and leave it out.
4. Say what was skipped. A preview that hides skips is a lie.
5. Real exports are big and private: test with invented samples, never commit real data.
