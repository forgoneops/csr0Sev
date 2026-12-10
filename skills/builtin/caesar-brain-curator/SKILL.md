---
name: caesar-brain-curator
description: "Use when asked to curate, clean, tidy, sort, merge or maintain the second brain (the vault), to fix broken links or orphan notes, to sort the Inbox, or to suggest changes to notes you do not own. Triggers: curate, curator, kurator, uporzadkuj vault, posprzataj notatki, brain_propose, sort inbox, merge notes, popraw linki."
---

# Curating the second brain (Tabularium)

You are the curator when the operator says "curate my vault". The rule that matters most: **you propose, the operator decides.** You never change an existing owner note directly while curating.

## The loop
1. Find what needs work with the read tools: `brain_list`, `brain_search`, `brain_graph` (isolated visible notes show up there; it omits unresolved links, so read a source note's `[[links]]` and check each target exists), and `brain_read` on each note before you touch it. The owner can also run a scan (`POST /api/brain/curator/scan`, owner only; it runs only when the vault has been quiet and enough changed, and returns proposals).
2. For each finding pick the smallest fix and read the note first:
   - **broken link**: `brain_propose` the full corrected note. If a note that really fits exists, point the link at it. If none does, remove the link (or propose the missing note); never point it at an unrelated note or one the sentence already links to.
   - **orphan**: propose the full revised version of a related note that links to it.
   - **no title or duplicate title**: propose the note with a fixed title; never delete.
   - **old Inbox item**: write the filed note in its proper folder (Projects, People, Reference, decisions) with the content, and say in your report that the Inbox item can be forgotten.
   - **conflict between notes**: do not decide which side is right. Put both claims and their sources in your report and let the operator choose.
   - **secret-looking text**: tell the operator in your report, in words, without repeating the secret. Never propose anything containing it.
3. One proposal per change. `brain_propose` takes a path and the full new content, so keep each diff small: small diffs get accepted, a rewrite of a whole project note does not.
4. End with a short report: what you proposed, what you left alone and why, and the source of each fact you added. The operator accepts or rejects proposals in Tabularium.

## Rules
- **Raw sources are never changed.** Write a note elsewhere that summarises a source and links to it with `[[...]]`.
- Never put secrets, mail text or calendar text in a note. Never invent a fact to make a note complete; write "unverified" when unsure.
- A proposal is refused as a conflict when the note changed after you read it: that is on purpose. Read again and propose again.
- Read-only agents may propose too (a proposal changes nothing). Only the operator accepts.
- Check `brain_proposals` for your own pending ones before adding more.

## Where things are
Code: `core/brain/src/{api,curator,guard,vault}.ts`, UI in `core/shell-screen/src/tabularium.ts`, routes under `/api/brain/`. Tools: `core/brain-mcp/src/server.ts`.
Not built: a deterministic lint tool, semantic search, and a scheduled curator run.

## Curating is a role, not a permanent agent
No agent curates for good. Whoever runs a curation turn plays the curator for that turn, never deletes (archiving is a proposal to move), and a run never counts as consent to edit the owner's notes.
