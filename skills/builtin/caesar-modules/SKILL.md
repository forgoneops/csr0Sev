---
name: caesar-modules
description: What each CAESAR module and shell surface does, where its API lives and how to check it is working. Use when asked how a page works, to use or verify a module, or before changing one.
---

# CAESAR's modules

Optional features are modules in `modules/<id>/` with a `manifest.json` (id, grants, entry point). `GET /api/modules` lists them and their status; `POST /api/modules/:id/toggle` with `{enabled}` toggles one (owner only). Use the configured shell origin, not a hard-coded one. For overall health use `GET /api/setup/doctor` and `GET /api/operations/summary`.

## Shell surfaces and where their API lives
| Surface | What it is for | Check it with |
|---|---|---|
| Chat and Agents | chat with the connected agents; the crew | `GET /api/chat/sessions`, `GET /api/crew` |
| Operations | activity, spend and budget | `GET /api/operations/summary`, `GET /api/operations/spend` |
| Brain (Tabularium) | the shared Markdown memory; per-agent read/write grants checked on every Brain MCP call (not an OS sandbox) | `GET /api/brain/access`; test allowed and denied calls |
| Missions | one objective planned into steps, with approval gates | `GET /api/missions` |
| Diff review | review agent changes before they land | `GET /api/diff/changes` |
| Skill Vault | installed skills and the vault groups | `GET /api/skills`, `GET /api/harness/vault/groups` |
| Scheduler | job management and a manual Run now (recurring execution is not wired) | `GET /api/harness/jobs` |
| Setup | detect agents and tools, connector settings, Doctor | `GET /api/setup/doctor` |
| Approvals and Operations activity | what needs the owner's yes | the Approvals panel and the Operations feed |

## Modules (`modules/`)
`caesar-board` (tasks, runs, orders), `caesar-business`, `caesar-crew`, `caesar-desktop`, `caesar.devices` (manifest id), `caesar-engines` (local models; execution needs host wiring), `caesar-integrations` (mail and calendar; live reads need host wiring), `caesar-marketplace`, `caesar-media` (video stories; rendering needs host wiring), `caesar-missions`, `caesar-terminal`, `caesar-voice`, `caesar-widgets`. Read a module's `manifest.json` for its grants and description before changing it.

## Operating rules
- Read the module's `manifest.json` and entry file before changing it. `caesar-plugin` covers making a new one.
- Do not restart the service while an agent run is active; check current chat sessions and Operations activity first. Do not read `.env`, auth files or secret stores.
- For a module's look, follow `caesar-ui-craft` and `caesar-motion`; theme tokens and art live in `themes/neo-roma/`.
