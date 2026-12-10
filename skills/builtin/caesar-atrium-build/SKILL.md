---
name: caesar-atrium-build
description: "Use when adding or changing anything in the CAESAR Evolved shell (core/shell-screen): a page, a panel, a control, a setup step, a chat view. Also: 'wire this page', 'dodaj strone', 'shell'."
---

# Building in the shell

The shell is `core/shell-screen/`: `index.html`, TypeScript in `src/`, bundled by the shell server (`src/index.ts`). Theme tokens live in `themes/`. It runs as a web app/PWA and in the native shells.

## Rules
1. **Keep the existing structure.** Same layout, same workspaces, same panels. Improve, do not replace.
2. **No invented data.** A view shows real data from the core or says plainly that it has none. No demo numbers.
3. **Data goes through the shell API.** Add a handler in `src/index.ts` (or the owning core package's `api.ts`), fetch it from the view in `src/`, render the result. Do not hard-code values in markup.
4. **Events** follow the target view's own pattern (see `chat-ui.ts`, `tabularium.ts`, `operations-ui.ts`); do not mix in a second event system.
5. **Never replay an entry animation on a re-render.** Pressing a button must not look like a reload. Respect `prefers-reduced-motion`.
6. **Icons** use the `data-icon` pattern with SVGs from `core/shell-screen/icons/`; add new icons there.
7. **Styles** go in `src/style.css` or the surface's own stylesheet (`tabularium.css`, `chat-panel.css`, `updater.css`, `slice6.css`); colours come from theme tokens (`themes/neo-roma/theme.css`), never raw values. Targets 44 px, visible `:focus-visible`.
8. **Text** goes through the shell's localisation (EN and PL), not hard-coded strings.

## Where things live
- Shell HTML and boot: `core/shell-screen/index.html`, `src/client.ts`.
- Chat and agents: `src/chat-ui.ts`, `src/chat-panel.ts`; setup: `core/setup/`; connectors: `/api/connectors`; setup state: `/api/setup/{state,detect,hardware}`; approvals decide at `/api/approvals/<id>/decide`.
- Brain: `src/tabularium.ts`; operations: `src/operations-ui.ts`; updates: `src/updater-ui.ts`.

## Verify
Run the shell tests (`cd core/shell-screen && bun test`) and the real-browser harness `core/shell-screen/test/browser/run.sh` (each scenario at desktop and phone width) before saying it is done.
