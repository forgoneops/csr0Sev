---
name: caesar-second-brain
description: "Use when anything must be remembered, looked up or written down for the long term: the operator's people, projects, decisions, preferences, meetings; when asked to remember, check memory, 'second brain', 'vault', notes; or when setting up, checking or widening who may read and write the brain."
---

# The second brain (Brain, page Tabularium)

A vault of plain Markdown on disk, shared by the operator and the crew. Its location is the configured Brain root; `GET /api/brain/status` reports what exists. Agent turns started from CAESAR may carry the `caesar-brain` tools; use only the ones your turn actually has. If a vault note describes the protocol (where things live, what never to do), read it first.

## Use it
1. `brain_search` before you answer from memory about a person, a project or a past decision; `brain_read` the best hit; `brain_list` to browse a folder; `brain_links` and `brain_graph` follow real `[[links]]`.
2. **Take notes the operator dictates.** `brain_inbox` drops a signed note into `Inbox/` for the operator to file; `brain_daily` appends a line to a Daily note. Say where it went. Do not file captures yourself unless asked.
3. **Drop your knowledge into it.** Anything that should outlive this conversation (a decision and its reason, an operator preference, how a setup really works, a project's state) goes into the brain before you finish. Write only where you have access: `brain_write` for your own folder (`agents/<name>/`), `Inbox/`, `Daily/` or a note the owner granted. Owner notes are refused: use `brain_propose` and the owner accepts in Tabularium. Search first, extend a note instead of copying it, say where a fact came from, mark guesses "unverified". Every write is signed with your name.
4. Folders beyond `Inbox/`, `Daily/` and `agents/` are the operator's own choice. Do not assume a layout; look with `brain_list`.

## Access
- Access is a per-agent read and write policy, set by the operator in Tabularium. A malformed policy fails closed (nothing is readable or writable). Owner notes stay the owner's; timed grants allow one agent to edit one note.
- `GET /api/brain/access` shows the policy, `GET /api/brain/grants` the grants, `GET /api/brain/status` what is present.
- The policy guards the brain tools only. An agent running outside CAESAR (the operator's own terminal) is not wired automatically; show the operator what to add, never edit their global agent config yourself.
- Never work around a refusal: access is the operator's setting.

## Search, curation, sync
- Agents use `brain_search`, which applies the read guard. `GET /api/brain/notes?q=` is an owner HTTP search without per-agent filtering.
- The Curator scan proposes links between notes that share tags (`POST /api/brain/curator/scan`); the operator accepts or dismisses them in Tabularium. See skill `caesar-brain-curator`. The onboarding interview is skill `caesar-brain-onboarding`.
- Imports are `caesar-brain-import`; vault sync is `caesar-vault-sync`.
- Tabularium shows proposals, grants, the memory map, Inbox, Sync and Curator.

## Never
Secrets in notes. The text of the operator's mail or calendar. Deleting anything (leave deletion to the operator). Rewriting another agent's note without reading it.

## Not built (do not promise)
Search by meaning (embeddings) and suggested links by similarity.
