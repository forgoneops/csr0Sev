---
name: caesar-update
description: Update a CAESAR install to a new signed release with a way back, or recover from an interrupted update. Use when the operator asks to update, upgrade, roll back, recover an update or check which version is installed. Triggers: update, aktualizacja, cofnij aktualizacje, rollback, wersja.
---

# Update with a way back

The updater lives in `core/updater/` (tests in `core/updater/test/`) and is driven from the Updates panel in the shell. The shipped web and native entry points supply no `UpdaterService`, so all three routes answer 503 `updater_unavailable` until the host wires one in.

| What | How |
|---|---|
| Version, channel, receipts | `GET /api/updater/status` |
| Preview a backup | `GET /api/updater/backups/:id/preview` |
| Recover an interrupted update | `POST /api/updater/recover` |

## How it works
- A release is applied only if its Ed25519 signature and file checksums verify (`core/updater/src/signing.ts`). There is no bypass.
- Before applying, the updater takes a backup archive of the install into its state directory and writes a receipt for every attempt, refused or applied.
- If an update is interrupted, recovery restores from that backup.
- Owner edits to install files are detected against a recorded baseline and handled by the updater, not overwritten silently.

## Rules
- Updating and recovering are the owner's decision. Say what the backup covers before running recovery, and that data written after the update may be lost if the backup is restored.
- Never skip signature checks or apply an unsigned release.
- Check the panel's receipts after an update and report any refusal reason as it is.
