---
name: caesar-ui-sdk
description: "Use when building or changing an interface control in the CAESAR shell: select, menu, popover, dialog, tabs, listbox, command palette, drag and drop. Covers keyboard, focus, dismissal and ARIA for plain-HTML controls dressed in the theme tokens."
---

# Shell controls: keyboard, focus, ARIA

The shell (`core/shell-screen/`) is plain HTML, CSS and TypeScript. There is no component library: each control carries its own behaviour. Look at a similar control in `core/shell-screen/src/` and its tests in `core/shell-screen/test/` before writing a new one.

## Rules
- Prefer a native element (`button`, `dialog`, `details`, `input`) when it does the job. Add a `role=` on a `div` only when no native element fits, and then add the full pattern: name, state, keys.
- Keyboard: every action reachable by tab and keys. Arrow keys inside lists and menus, Enter or Space to act, Escape to dismiss and return focus to the opener.
- Focus: visible focus ring, focus moves into a dialog or popover when it opens and back when it closes, never lost on the page body.
- Name every control (visible label or `aria-label`). Reflect state with `aria-expanded`, `aria-selected`, `aria-pressed`, `aria-disabled`.
- Style from the theme tokens and existing state selectors, not hard-coded colours. Icons come from the shell icon set (see `caesar-icons`).
- Desktop and mobile parity: no hover-only actions, 44px touch targets, a button for anything gesture-only.
- Do not use it for canvas or WebGL views; they own their input handling.

## Done means
`bun run typecheck`, a test that drives the control by keyboard and checks focus, and a look at it at 390px and 1440px (`core/shell-screen/test/browser/run.sh`). Check these behaviours in the control you built; do not assume a helper supplies them.
