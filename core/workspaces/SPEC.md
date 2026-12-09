# Build request: CAESAR core, piece 1 (workspaces and dashboard layout)

Build a small pure TypeScript library with tests. No UI, no server, no network, no runtime dependencies. Run tests with `bun test`. Do not copy code from anywhere; build from this text only. Do not read folders outside this project. Do not push or publish.

Every numbered rule below needs at least one test named after its id. Where a rule gives numbers, test those numbers. If a rule is ambiguous, ask instead of guessing.

All operations are pure: they take a state and return `{ ok: true, state }` or `{ ok: false, error }` and never change the input.

## State
- State: `{ version: integer, active: id, boards: Board[], loadRecovery?: LoadRecovery[] }`.
- Board: `{ id, name, layouts: { desktop: Item[], tablet: Item[], phone: Item[] } }`.
- Item: `{ id (widget id), x, y, w, h }`, integers in grid cells.
- Unknown fields on state, board, layouts, and items are retained by loading and every edit that retains that object. When moving an item onto an existing copy, both copies' non-conflicting fields are retained; for a conflicting field the destination value stays active and both values are recorded in `loadRecovery`.
- `LoadRecovery` is `{ path: string, reason: string, value: unknown }[]`. It retains raw values that cannot stay active or must be normalized, including malformed records, duplicate ids, and values changed by normalization. It is part of state and survives later edits. Deliberate deletion of an item, board, or layout through the corresponding operation also deletes its attached unknown fields.
- The board with id `main` always exists and is first.

## Workspaces
- W1 Loading a state without `main` adds it, first, named `Main`, with empty layouts. A `main` with an empty name is named `Main`. If source data is normalized or cannot remain active, its original value is recorded in `loadRecovery`.
- W2 An `active` id that matches no board becomes `main`; the original value is recorded in `loadRecovery`.
- W3 Create: the new board is last, has empty layouts and becomes active. The caller passes the new id; an id already in use is refused.
- W4 The default name is `Workspace N` with the smallest N >= 2 that no board uses.
- W5 Names are trimmed. Empty or longer than 40 characters is refused (create and rename).
- W6 New boards are refused with `too_many_boards` when 20 boards already exist. Loading keeps all stored boards even above 20. Repeated valid board ids are retained by assigning each later board the first unused deterministic id `<original>~duplicate-N`, starting at N=2; invalid or empty ids get `recovered-board-N`. Original ids are recorded in `loadRecovery`. These generated ids skip ids already in the stored input or already assigned.
- W7 Delete: `main` is refused. Deleting the active board makes `main` active; deleting another keeps the active one.
- W8 Select by position 1..9 returns the board at that position, or is refused when none exists.
- W9 Select by id returns the board with that stable id regardless of its position, or is refused with `not_found` when it does not exist. Selecting the active board is a no-op. Position selection remains available for Alt+1..9.

## Versions
- V1 Every successful change needs `baseVersion` equal to the state's version, and increases it by 1. Otherwise error `conflict` and nothing changes.

## Grid
- G1 Device class from width in px: >= 1100 desktop, >= 720 tablet, else phone. Columns: 12, 8, 2.
- G2 Size presets (w x h). desktop and tablet: s 4x2, m 4x3, l 8x4. phone: s 1x2, m 2x2, l 2x4.
- G3 Clamping: w in 1..columns; h in 1..12; x in 0..columns-w; y in 0..200; non-integers are rounded; a value that is not a finite number becomes w=1, h=2, x=0, y=0. A loaded item's raw record is retained in `loadRecovery` if this changes geometry.
- G4 Settling: order items by (y, x), with the item just placed first. The placed item keeps its cell. Each other item, in that order, starts at y=0 and moves down one row at a time until it overlaps nothing already settled; its x is unchanged.
- G5 Adding: settle the existing items, then put the new one at the first free cell, scanning y from 0 and, within a row, x from 0.
- G6 Move and resize use G3 then G4 with that item as the placed one. Resize keeps h >= 2, and w >= 2 except on phone (w >= 1).
- G7 Remove settles the rest.
- G8 Swap with neighbour: in (y, x) order, exchange the positions of the item and the previous or next one, then settle with the item as the placed one. At either end nothing changes.
- G9 An edit on one device class does not change the other two.
- G10 Adding is refused with `layout_full` if the device layout already contains 80 items, including hidden items. Loading keeps every stored item even above 80; additions remain refused until the layout is below the limit.
- G11 Repeated widget ids in a loaded layout: the first is active; every later full record is retained in `loadRecovery` with its path and original value.

## Lossless loading details
- Unknown fields and valid over-limit collections remain in the active state.
- Invalid containers and records that cannot be represented as active state are stored as raw values in `loadRecovery`; the active state receives the documented usable default or omits the invalid record.
- Normalized scalar values and item geometry retain their original values in `loadRecovery`. Recovery entries are never silently discarded by state edits.
- A user-directed delete, reset, or replacement may remove the targeted entity and its attached unknown fields; this is an operation, not loader normalization.

## Unavailable widgets (a plugin is off or failed)
The caller passes the set of widget ids that are available now.
- U1 The visible layout contains only available items, settled (G3, G4).
- U2 No operation other than deleting the whole board ever removes or changes a stored unavailable item. This includes add, move, resize, remove, swap, moving between boards and reset.
- U3 Saving an edit stores the new visible items plus every unavailable item unchanged.
- U4 When an item becomes available again it takes its stored cell if that overlaps nothing visible; otherwise the first free cell by the G5 scan. Several returning items are placed in stored order.
- U5 An edit that targets an unavailable item is refused.
- U6 The library tracks returning items itself; callers pass only the available set. Whenever a successful edit stores an unavailable item, that stored item is marked `held: true` (the only change allowed to it, and U2 allows it). A held item that is available again is a returning item for U4. The first successful edit that stores it as visible removes the mark. Loading keeps the mark. The `returning` parameter is removed from every public function. Reading a layout (no edit) never changes state. An item that became unavailable and available again with no edit in between has no mark and needs none.

## Moving a widget between boards
- M1 It applies to all three device classes in one change.
- M2 It is removed from the source. In the destination it is added by G5 with the preset size the caller passes.
- M3 Where the destination already has it, that copy keeps position and size.
- M4 If any destination layout would exceed G10, the whole move is refused and nothing changes.

## Reset
- R1 Only on `main`, one device class: the visible items are replaced by the caller's base widgets, added in order by G5 with their preset sizes. Unavailable items stay (U2).

## Done means
`bun test` passes; every id above appears in a test name; a short README lists the public functions.
