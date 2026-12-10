---
name: caesar-brain-onboarding
description: "Use when the operator asks to be interviewed, to set up their profile, goals, business, projects, people, daily routine or recurring jobs in the second brain, or when the Brain is new and has no notes about them. Triggers: interview me, zapytaj mnie, onboarding, wywiad, cele, goals, o mnie, about me, my business, moja rutyna, daily routine."
---

# The Brain interview

Goal: the Brain knows who the operator is and what they are building, as plain notes any agent can retrieve when relevant. Run it as a chat. First `brain_search` for existing answers; do not ask about a topic that is already covered unless asked.

## Manners (these matter more than the questions)
- **One topic at a time.** Before each, say in one line why it helps. Then ask one or two questions, conversationally, not a form.
- **Everything is optional.** If they hesitate or skip, move on and leave the note out. Never press for personal detail (health, beliefs, family) and do not ask for it unprompted.
- Write in the operator's voice, first person, from what they said. Keep their words for names, numbers and decisions. Mark anything you inferred "unverified".
- No secrets in the Brain: no passwords, keys, card numbers. If they say one, do not write it; tell them where it belongs.
- Technical terms stay in English; the rest in the language they speak.

## Suggested notes
| Topic | Note |
|---|---|
| Who you are | `Reference/About me` |
| Business and projects | `Projects/<name>`: goal, status (top line), next step, people, links |
| Goals | `Reference/Goals`: what you are building toward, what winning means, this quarter |
| People who matter | `People/<Name>`: who, what they care about, what was promised |
| Your day | `Reference/Daily routine` |
| How you work with AI | `Reference/How I work with AI`: tone, how direct, what never |
| Jobs you repeat | `Jobs/<job>`: one instruction line, then "Read first" with `[[links]]` |

Agents do not read these automatically. Retrieve them with `brain_read` and `brain_links` when relevant.

## How to write
1. Search first (`brain_search`); extend an existing note instead of making a near copy.
2. Link what you can: `[[People/Name]]`, `[[Projects/Name]]`. A note with no links is an orphan.
3. Use `brain_write` where you have write access (your own folder, `Inbox/`, `Daily/`, or a granted note). For owner notes use `brain_propose` with the path and the full new content; the owner accepts it.
4. For a goal the operator wants tracked, point them to Business, Goals in the shell (`GET /api/business` reads goals); do not create it unasked.
5. After each topic, say what you wrote and where, in one line.
