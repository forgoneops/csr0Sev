---
name: caesar-vox
description: "Use when the owner wants to dictate into CAESAR: tap or hold a shortcut, speak, get text at the cursor. Voice module with a configurable local recognizer, off until the owner turns it on and gives consent. Operator only."
---

# Vox (dictation)

Dictation is part of the Voice module (`modules/caesar-voice/`, routes in `core/shell-screen/src/slice8-api.ts`). Owner only.

## Routes
- `GET /api/voice` returns settings, connection state and the transcript library.
- `POST /api/voice/settings` changes them: `enabled`, `consent`, `dictation.mode` (`tap` or `hold`), `dictation.shortcut` (default `Super+H`), `wake`, `keepAudio`, `dictionary` (from/to replacements). Consent is set only by the owner's own click, never by an agent.
- `POST /api/voice/dictation/start`, `/stop`, `/cancel`. Cancel drops the recording.
- `DELETE /api/voice/library/:id` removes one transcript.

## Behaviour
- Off by default: no wake word, no kept audio, consent unknown.
- Tap toggles recording; hold records while the key is down. The service supports both, but the shipped shell wires neither shortcut events nor recognition and text insertion drivers, so tap/hold depends on the host.
- The speech recognizer and the text inserter are drivers the host supplies. With no recognizer the flow returns `recognizer_not_connected`: say so, never fail silently.
- The recognizer runs locally or is the host's choice; the module adds no network.

## Privacy
Audio is discarded after transcription unless `keepAudio` is on. The text is saved to the transcript library; the owner can delete any entry.

## Tests
`bun test modules/caesar-voice/test/voice.test.ts`.
