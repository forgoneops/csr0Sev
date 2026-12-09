# CAESAR core, piece 1: workspaces and dashboard layout

Pure TypeScript, no runtime dependencies. Run the tests with `bun test`.

Every changing function takes a state and returns `{ ok: true, state }` or `{ ok: false, error }`.
The input is never changed. Each one needs `baseVersion` equal to `state.version` (else `conflict`)
and adds 1 to the version when it succeeds (V1). A call that ends up changing nothing (swap at an
end, selecting the active board) returns the same state and keeps the version.

## Public functions

Loading and grid helpers (no version):
- `loadState(raw)`: any stored value to a usable state (`main` first). Unknown state, board, layout, and item fields survive. Values that need normalization, malformed records, and duplicate ids are preserved in `state.loadRecovery`; see “Loading and limits” below.
- `deviceClass(width)`, `columns(device)` (G1)
- `presetSize(device, preset)` (G2)
- `clampItem(item, device)` (G3)
- `settle(items, placedId?)` (G4)
- `firstFreeCell(items, w, h, columns)` (G5 scan)
- `visibleLayout(board, device, available)`, `visibleItems(stored, device, available)` (U1, U4, U6; reading never changes state)
- `defaultName(state)` (W4), `cleanName(name)` (W5)

Workspaces:
- `createBoard(state, { baseVersion, id, name? })` (W3-W6)
- `renameBoard(state, { baseVersion, id, name })` (W5)
- `deleteBoard(state, { baseVersion, id })` (W7)
- `selectBoard(state, { baseVersion, position })`: also returns `board` (W8)

Layout edits, all with `{ baseVersion, board, device, available }`:
- `addItem(..., id, preset)` (G5, G10)
- `moveItem(..., id, x, y)`, `resizeItem(..., id, w, h)` (G6)
- `removeItem(..., id)` (G7)
- `swapItem(..., id, direction: "prev" | "next")` (G8)
- `resetLayout(..., base: { id, preset }[])` (R1, `board` must be `main`)
- `moveWidgetToBoard(state, { baseVersion, from, to, id, preset, available })` (M1-M4)

`available` is the set of widget ids available now; callers pass nothing else (U6). When a
successful edit stores an unavailable item, it marks it `held: true`. A held item that is available
again is a returning item (U4), and the first edit that stores it as visible drops the mark.
`loadState` keeps the mark. The mark is set only in the device layouts an edit actually stores.

## Loading and limits

Loading never silently drops stored input. Unknown fields on retained state, board, layout, and
item objects survive edits. `loadRecovery` is a list of `{ path, reason, value }` entries holding
raw values that cannot remain active or had to be normalized. This includes malformed records,
invalid containers and scalar values, item geometry normalized by G3, repeated widget records,
and original ids for rekeyed boards. The recovery list itself travels with state through edits.

Repeated board ids are preserved by assigning a deterministic unique id to each later board:
`<original>~duplicate-2`, then the next free suffix. Invalid or empty board ids use
`recovered-board-1`, then the next free suffix. Generated ids avoid ids found anywhere in the
input. The original id is also kept in `loadRecovery`.

Loading keeps more than 20 boards and more than 80 items in a device layout. The limits apply to
new operations: creating when 20 boards already exist returns `too_many_boards`; adding when a
layout already contains 80 items, including hidden items, returns `layout_full`. Repeated widget
ids keep the first copy active and preserve each later raw copy in `loadRecovery`.

Explicit deletion or replacement through the public operations can remove the targeted entity
and its attached unknown fields. When moving an item onto an existing destination copy, the
destination's geometry and conflicting metadata stay active; source-only metadata is added, and
both conflicting values are recorded in `loadRecovery`.

## Error codes

`conflict`, `layout_full` (from the spec), plus `not_found`, `invalid_id`, `id_taken`,
`invalid_name`, `too_many_boards`, `main_protected`, `unavailable`, `already_present`,
`same_board`, `not_main`, `invalid_preset`.

## Decisions where the spec was open

- W8 makes the selected board active as well as returning it.
- Name length counts characters (code points), after trimming. Duplicate names are allowed.
- Settling may push items below y=200; the G3 cap applies to the cell an item is placed at.
- G8: after swapping, both items are clamped (G3) so a wider item stays inside the grid.
- R1 skips base widgets that are unavailable or listed twice; a stored unavailable copy stays.
- M: if the widget is missing from a source layout, only the destination changes there.
  Moving to the same board is refused (`same_board`).
- Stored layouts list the visible items in settle order, then the unavailable ones in stored order.
- Repeated widget ids in one stored device layout keep the first active; later records are preserved in `loadRecovery` (G11).
- Loading retains board and item collections over the creation limits. The limits refuse new additions only (W6, G10).
- An edit that normalizes stored input retains the raw value in `loadRecovery`; unknown fields on retained entities survive loading and edits.
