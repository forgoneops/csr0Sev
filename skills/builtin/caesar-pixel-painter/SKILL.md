---
name: caesar-pixel-painter
description: Paint exact pixel art (icons, sprites, avatars, tab art) on a fixed palette by building it from shapes and per-pixel edits, and check it as a pixel grid. No image model needed. Use for CAESAR's own small art on the theme palette. Triggers: pixel art, sprite, ikona, piksele, avatar pikselowy.
---

# Pixel painter (paint with tools, see the grid)

Method: do not generate an image, **paint** one: shapes and per-pixel edits on a small palette, then look at the pixels and fix what is wrong. Use whatever tool you have that gives exact pixels (a small script of your own, an image library, an editor). Keep the source (script or op list) next to the PNG so the result is replayable.

## Loop (do it in this order)
1. **Palette first.** Take 4 to 8 colours from the active theme tokens (`themes/neo-roma/tokens.json`, or `themes/neutral/tokens.json`). Index 0 is the darkest. Never invent colours outside the palette.
2. **Block the shapes first**, at the real size: big shapes, then shading, then single pixels.
3. **Look at the actual grid.** Dump it as text (one character per pixel, `.` for transparent) or open the image enlarged. Is the silhouette right, are the edges clean, is there one clear light side?
4. **Fix with a few changes, not by redoing it all.** For anything symmetric (faces, crystals, sprites) paint one half and mirror it.
5. **Export** a transparent RGBA PNG with nearest-neighbour upscaling, so the edges stay hard.

## Rules
- Work at the real size (16, 24, 32, 48). Upscale only at export.
- Trademark: the scar and the crystal always glow (use the lightest palette colour on them). No ape or skull; no copyrighted characters.
- CAESAR's own UI icons follow `caesar-icons` and `caesar-legio-icons`. This skill is for when a new one must be pixel style.
- A result is "done" only after you looked at the grid and at the PNG, not after the tool ran.
