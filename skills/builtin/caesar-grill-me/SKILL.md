---
name: caesar-grill-me
description: "Grill me: the general interview that starts a relationship with a user or a client. Use at first setup, when a new agent or task starts, when the user says 'Ask questions about me and my business', and whenever you do not know what the user expects. Triggers: grill me, ask questions about me and my business, poznaj mnie, zapytaj mnie, wywiad, about me, brand kit, materialy klienta"
---

# Grill me

Every role starts by learning what the user expects, so the work comes out right the first time and the user is spared guessing. This is a chat interview, run by the agent. Role-specific interviews (`caesar-grill-<role>`) add their own questions on top of this one.

## Start
Say or ask: **"Ask questions about me and my business."** Works in any chat, with any agent. Outside CAESAR, paste the same sentence into the agent.

## When to run it
| When | What |
|---|---|
| First setup | Ask about the person and the business. The Business card in Business holds the answers the owner typed; read it first and ask only what it lacks. |
| A new agent or role | Follow up in chat with that role's questions. |
| A new task | Short: purpose, deliverable, who it is for, deadline, quality bar, materials, limits. Ask them directly. |
| On request | Any time the user asks. |

## The card
Keep the answers in a note per role and user, for example `agents/<name>/<Role>.md`, in the user's own words, with a "Still open" list. Read it before you start. **Never guess what the card does not say: ask.**

## Client style
A client may want their own look. Ask for the materials (logo, colours, fonts, tone, an example they love, music rights) and **wait** for the needed ones; check by hand what is missing. Never fall back to your own default style for a client.

## Manners
One or two questions at a time, one line on why. Everything optional, nothing private pressed. Keep their words. Mark inferred things unverified. No secrets in notes. If the user is unsure, offer two or three concrete options. Technical terms stay in English.

## Where the answers go
Write a new card with `brain_write` inside the paths you were granted. If the card is the owner's, send the full new version with `brain_propose` and say it is pending until the owner accepts.
