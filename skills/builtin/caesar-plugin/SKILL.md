---
name: caesar-plugin
description: Create or change a CAESAR module (a panel, an API, a connector) from scratch. Use when the operator asks for a new feature, panel, integration or tool inside CAESAR.
---

# Making a CAESAR module

Evolved features ship as modules: `modules/<id>/` with a `manifest.json`, an entry file, tests, and a scoped host interface. The host is `core/modules/` (`ModuleHost`). Built-in modules are registered in `core/modules/src/builtin.ts` and wired in `core/shell-screen/src/index.ts`. Read one small module (for example `modules/caesar-board/`) before you start.

## Removable, client-specific modules
When a feature must be removable, trace ownership across server and shell before coding: manifest, host registration, API handlers in the shell server, shell mounts in `core/shell-screen/src/client.ts`, and every direct sibling-module import. A manifest alone does not make a feature detachable. Keep feature-specific logic, tests and docs in `modules/<id>/`; core changes must be generic contracts. Check both directions of every dependency: an importer or a hard-coded route can pin a module even when its own files are in its folder. Preserve module data when removing code. Do not call it hot-pluggable unless that is implemented and tested.

Before coding, state where uploaded assets live, whether they leave the browser or the CAESAR host, which provider receives them, and whether outputs are stored or published. Prefer local processing. Do not send client media to an AI or image service, or publish anywhere, without explicit approval. Keep export separate from publish.

## Steps
1. `modules/<id>/manifest.json` (validated by `core/modules/src/manifest.ts`):
```json
{ "id": "<id>", "name": "<Name>", "version": "0.1.0", "required": false,
  "entry": "src/index.ts", "grants": ["ui:panel"], "sha256": "<digest of entry>",
  "description": { "en": "<one plain sentence>", "pl": "<jedno proste zdanie>" } }
```
Grants are a closed list: `ui:panel`, `ui:livebar`, `storage:scoped`, `chat:command`, `events:subscribe`, `network:egress`. Ask for the fewest. An unknown grant, a bad id or a checksum mismatch is rejected.
2. Entry in `modules/<id>/src/index.ts`, plus `package.json`, `tsconfig.json` and tests in `modules/<id>/test/`. It runs behind the host's isolation; use only what its grants allow (scoped storage, events, egress). A crashing module must not take the host down.
3. Expose it: a handler in the shell server (`core/shell-screen/src/index.ts`) or a `core/<area>/src/api.ts`, and a view in `core/shell-screen/src/` following an existing one. Keep types with the owning module or core package. When you consume another API, check its pagination, caps and time windows before showing a result as complete; show known limits in the UI.
4. Shell UI: follow the shell patterns (localised EN and PL strings, `data-icon` icons from `core/shell-screen/icons/`, styles in the surface stylesheet, theme tokens only). Background work must stop when the module is switched off.
5. For a module that wraps a CLI, follow `references/cli-backed-integration.md`.
6. Verify in layers: focused tests (`cd modules/<id> && bun test`), then `bun run test:all`, typecheck, and `git diff --check`. Before claiming removable, remove only the module in a disposable worktree and check the shell still works and its data is untouched. A passing build is not proof of live activation; verify through the running shell after an authorized restart. Keep live UI checks separate from source checks.

## Theme independence
Every panel must work under any theme. Use theme tokens (`themes/neo-roma/theme.css`, `themes/neutral`), never a raw colour. Plain words in buttons and errors. Art and motion are optional, with a text fallback, and stop under `prefers-reduced-motion`. Where a surface calls for artwork, use the shipped Neo-Roma assets (`themes/neo-roma/art/`); keep it small and calm.
