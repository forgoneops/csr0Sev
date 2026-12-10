---
name: caesar-speech-engine
description: "Use when something needs speech to text: dictation, transcribing a recording or a meeting, or checking how the recognizer is configured. Also: 'transkrypcja', 'zamien nagranie na tekst', 'silnik mowy', 'whisper'."
---

# Voice and speech to text

Speech to text lives in the Voice module (`modules/caesar-voice/`): dictation anywhere, a local wake word, and file transcription with a recordings library. The shipped shell has no recognizer or wake driver and no route for file transcription; those are module capabilities that need host wiring. Audio reaches it through injected drivers; the recognizer is a `Recognizer` with `transcribe(audio, { lang })` returning timed segments. If no recognizer is configured, Voice reports why instead of failing silently.

## From inside CAESAR
- `GET /api/voice` returns status and the library.
- `POST /api/voice/settings` changes settings (enable, consent, language).
- `POST /api/voice/dictation/start`, `/stop`, `/cancel` control dictation.
- `DELETE /api/voice/library/:id` removes a transcript and any kept audio. The original of a transcribed file is the owner's and is left alone.
Routes are in `core/shell-screen/src/slice8-api.ts`.

## Rules
- Check the configured recognizer before promising a language or quality. Measure speed and accuracy on the actual target machine with a known text; do not quote figures from another machine and do not guess Polish accuracy.
- Local first: say where audio goes before it goes anywhere. Voice is off until the owner enables it and consent is granted.
- A recording of other people needs their consent before it is transcribed or kept.
- Delete what you no longer need from the library.
