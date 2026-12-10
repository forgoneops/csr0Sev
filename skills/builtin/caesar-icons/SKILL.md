---
name: caesar-icons
description: Draw and register an own icon for the CAESAR shell and replace emoji or glyph stand-ins. Use whenever a UI needs an icon (button, badge, status mark), or when a glyph such as ▶ ■ × + or an emoji appears in the UI. Triggers: ikona, icon, własne ikony, emoji w UI.
---

# Own icons, never glyphs

CAESAR draws its icons. No emoji, no Unicode symbols as icons (▶ ■ × + − ✓ 🎤), no icon libraries.

## Where they live
- `core/shell-screen/icons/<name>.svg`, one file per icon, served as `/icons/<name>.svg`.
- In markup: `<span class="icon" data-icon="<name>" aria-hidden="true"></span>`. The shell sets the mask from `data-icon` and colours it with `currentColor`. Never inline an `<svg>` in a component.
- Each icon name is registered in the asset lists in `core/shell-screen/src/index.ts` and `native/build.sh`.

## The recipe
1. SVG: `viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"`, content inside a 3 to 21 safe area, no fills (a play triangle is an outline), one idea per icon, at most 3 shapes. Match the existing set.
2. Save it in `core/shell-screen/icons/` and add the name to both asset lists above.
3. Replace the glyph with the `data-icon` span. Mirror with CSS (`scaleX(-1)`) instead of drawing a second icon for "previous".
4. Render it in the shell at 16, 24 and 64 px on the dark and light themes and look at it. Redraw anything that reads as something else.
5. Commit the svg and both registrations together.

## Names already taken
Check `core/shell-screen/icons/` first.

## Do not
- Do not use a text glyph "just for now". A missing icon is a task: draw it.
- Do not draw decorative detail that disappears at 16 px.
