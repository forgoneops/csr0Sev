---
name: caesar-terminal
description: "Use when the operator asks about the CAESAR terminal panel, its sessions and layout, or why the terminal refuses to open. Also: 'terminal', 'powloka', 'otworz terminal', 'dlaczego terminal nie dziala'."
---

# Terminal (module `modules/caesar-terminal/`)

A terminal panel in the shell, owned by the operator. Sessions can be created, titled and given a working directory; the layout (placement, hidden, split count, pane sizes, saved and loaded layouts) is stored per owner. Code: `modules/caesar-terminal/src/`, API handler in `core/shell-screen/src/slice6-api.ts`, panel in `core/shell-screen/src/slice6-ui.ts`.

API: `GET /api/terminal`, `POST /api/terminal/sessions`, `POST /api/terminal/sessions/:id/write`, `PATCH /api/terminal/layout`.

## Rules (hard)
1. **Owner only.** Every `/api/terminal` route answers 403 (`terminal_owner_only`) unless the request passes the owner authorization check. Never relax this.
2. **Agents never get a terminal.** Do not give an agent a token for these routes, and do not drive the terminal on the operator's behalf.
3. The terminal is the operator's own surface and is **not** covered by the module sandbox (`caesar-isolation`).
4. The shell's `/write` handler only appends the supplied text to the session transcript; it does not run commands. The module's driver (`pty-driver.ts`) runs commands with a timeout and an output cap, blocks shell wrappers (`sh`, `bash`, `pwsh` and so on), and rejects working directories outside its root. Read it before promising what a session can run.

## When it will not open
403 `terminal_owner_only`: the request is not authorized as the owner; sign in as the owner. Other errors: read the response `error` code. Driver codes: `empty_command`, `nul_byte`, `shell_wrapper_blocked`, `cwd_outside_root`, `cwd_invalid`, `spawn_failed`.
