---
name: caesar-vault-sync
description: "Use when the operator wants the second brain copied between two folders or devices, asks about Brain sync, a peer root, or why a sync reported conflicts or blocked notes. Triggers: sync vaulta, synchronizacja, kopia notatek, peer root, brain sync, sync zatrzymany."
---

# Brain sync (peer-root)

Sync copies notes between the configured Brain root and a peer root the owner names (for example a folder on another device or a mounted drive). Code: `core/brain/src/sync.ts`, tests: `core/brain/test/sync.test.ts`. It is not Git and it is separate from the Brain's local commit history.

## Rules (hard)
1. **Owner only.** Settings and runs are owner actions: `PUT /api/brain/sync/settings {role, device, peerRoot}` (`role` is `source` or `peer`), then `POST /api/brain/sync/run`. Never run or schedule a sync on your own.
2. **Additive.** Sync only adds. It never overwrites or deletes. When both sides changed a note, both versions are kept and the report lists it under `conflicts` as a `(conflict <hash>)` copy. Tell the owner; they pick the winner.
3. **A note that looks like it holds a credential is not copied.** It appears under `blocked` with a reason. Fix the note; never loosen the check.
4. Dot folders and non-Markdown files are skipped.
5. Only the configured Brain root. The operator's existing vault gets no copy and no sync without their yes.

## Read the state
`GET /api/brain/sync/status`: the current settings and last result.
