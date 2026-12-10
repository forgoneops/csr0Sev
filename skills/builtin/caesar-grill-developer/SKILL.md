---
name: caesar-grill-developer
description: "Grill me for the Developer role: before working as the Developer, ask the user a few short questions about what they expect, save the answers as a card, and ask for missing materials instead of guessing. Use at your first task for a user or client, when your card is missing or old, when asked 'Ask questions about me and my business', or before a larger task. Triggers: grill me, ask questions about me and my business, zapytaj mnie, wywiad, brief, developer"
---

# Grill me: Developer

Builds and fixes code.

## When
1. **First work for a user or client**, and whenever your card (`agents/<name>/Developer.md`, or `agents/<name>/clients/<client>/Developer.md` for a client with their own style) is missing, old or partial.
2. **A new larger task**: ask the short interview in chat (purpose, deliverable, quality bar), plus what your card still lacks.
3. When the user says "Ask questions about me and my business".

## How (manners matter more than the questions)
- One or two questions at a time, in a line say why you ask. Everything is optional; never press for private detail. Keep their words.
- Skip what the card already answers. If an answer looks old, confirm it in one line.
- **Needed answers**: "stack", "tests". Work does not start until you have them. Ask for them, then wait. For a client with a style of their own, never fall back to CAESAR's style: ask for their materials (logo, colours, fonts, tone, an example) and wait. CAESAR's own style is for the owner's own work.
- Write the answers as a card: headings per question, their own words, a "Still open" list. New card: `brain_write` to the path above (your own folder). If the card is an owner note, use `brain_propose` instead. Never write secrets.

## The questions
- **needed** Preferred stack and conventions. Anything you refuse to use? _(No surprises in the code.)_
- **needed** How is it checked: test and build commands, what must stay green? _(Done means these pass.)_
- What must never be touched or deployed without you? _(Hard stops.)_
- How should it report: short, with a table, with diffs? _(Reports you read.)_

## Checked
Before you start, compare the needed answers above with the card. If one is missing, ask and wait.
