---
name: caesar-legio-icons
description: "Use when adding, changing or checking an icon in the CAESAR shell: the hand-drawn SVG set in core/shell-screen/icons/. Also: 'nowa ikona', 'dodaj ikone'."
---

# Shell icons

One family: ancient Neo-Roma meets cyberpunk. Keep new icons in the same family as the ones in `core/shell-screen/icons/`.

## The style rules
24 px grid, 2 px live-area padding, **1.7 stroke** (match the existing files), `stroke="currentColor"`, `fill="none"`, mitred joins, square caps, **no curves** where possible (turns at 90 or 45 degrees, the same cut as the UI corners). Roman motifs where they fit (laurel, column, crown, helmet). Every shape is our own drawing.

## Add or change one
1. Edit or add `core/shell-screen/icons/<name>.svg`. Copy an existing file (for example `add.svg`) as the template: `viewBox="0 0 24 24"`, one or two `<path>`s.
2. Add the name to the icon lists that ship them: the shell icon list in `native/build.sh`, and any other list that enumerates `/icons/<name>.svg` (grep for another icon name to find them).
3. Use it in the shell as `<span class="icon" data-icon="<name>" aria-hidden="true"></span>`. The client sets `--icon` to `/icons/<name>.svg` (see `hydrateIcons` in `core/shell-screen/src/client.ts`).
4. Look at it: render at 16, 24 and 48 px on the dark background and read it. Fix unclear icons before shipping.
5. Never put `--` inside an XML comment in an SVG; it breaks the file and the icon vanishes.
