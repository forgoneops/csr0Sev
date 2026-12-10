---
name: caesar-findings
description: "Findings: after every run of a repeatable workflow (a reel, a post, a report, a research job), record what it taught, and before the next run read what earlier runs taught. Use at the start and the end of any repeatable work. Triggers: findings, ustalenia, czego sie nauczylismy, po przebiegu, przed nastepnym razem, lessons learned, co zadzialalo"
---

# Findings

Each repeatable workflow keeps one note, one dated line per lesson. The agent reads it before the next run and adds to it after, so every run starts from everything learned before.

Where: `agents/<your-name>/Findings/<workflow>.md` (a path you may write). If the owner granted another path, use that.

## Before a run
Find the note with `brain_search` or open it with `brain_read`. Read it and any job note linked to it. Do not repeat what failed, repeat what worked, aim at the numbers.

## After a run
Read the note, add lines, write the whole note back with `brain_write` (it replaces the note, so keep the old lines). If the note is the owner's, send the full new version with `brain_propose`; it stays pending until accepted. One line each, each starting with the date (`YYYY-MM-DD`):
- **worked**: what you would do again (a hook, a cut, a wording, a source).
- **failed**: what to avoid, and why you think it failed.
- **numbers**: real results with their source (views, replies, minutes, cost). Numbers come from the source (the platform, the file), **never from memory**, and never invented. If the operator supplied them, say so.
- **next**: one thing to try on the next run.
Two to four lines is enough. Plain words. Read the note back after writing.

## Where it applies
- Video: which hook held attention, which cut dragged, real view numbers when the user gives them.
- Social posts: which landed, which channel, which hour; replies only as the user reports them.
- Research and curator jobs: which sources paid off, which were noise.
- Any recurring job: link its findings note from the job note, and tell the next agent to read the linked note first. Nothing loads it automatically.

## Manners
Never write secrets or a client's private data.
