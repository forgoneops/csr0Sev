// CAESAR core, piece 1: workspaces and dashboard layout. Pure functions, no dependencies.

export type Device = "desktop" | "tablet" | "phone";
export type Preset = "s" | "m" | "l";
/** `held` (U6): stored while unavailable by an edit; such an item is "returning" once available again. */
export interface Item { id: string; x: number; y: number; w: number; h: number; held?: true; [key: string]: unknown }
export interface Layouts { desktop: Item[]; tablet: Item[]; phone: Item[]; [key: string]: unknown }
export interface Board { id: string; name: string; layouts: Layouts; [key: string]: unknown }
export interface LoadRecovery { path: string; reason: string; value: unknown }
export interface State { version: number; active: string; boards: Board[]; loadRecovery?: LoadRecovery[]; [key: string]: unknown }
export type ErrorCode =
  | "conflict" | "layout_full" | "not_found" | "invalid_id" | "id_taken"
  | "invalid_name" | "empty_name" | "name_too_long"
  | "too_many_boards" | "main_protected" | "unavailable" | "already_present" | "same_board"
  | "not_main" | "invalid_preset";
export type Result<T = {}> = ({ ok: true; state: State } & T) | { ok: false; error: ErrorCode };

export const MAIN = "main";
export const DEVICES: readonly Device[] = ["desktop", "tablet", "phone"];
export const MAX_BOARDS = 20;
export const MAX_ITEMS = 80;
export const MAX_NAME = 40;
const MAX_Y = 200;
const MAX_H = 12;
const COLUMNS: Record<Device, number> = { desktop: 12, tablet: 8, phone: 2 };
const WIDE = { s: [4, 2], m: [4, 3], l: [8, 4] };
const PRESETS: Record<Device, Record<string, number[]>> = {
  desktop: WIDE, tablet: WIDE, phone: { s: [1, 2], m: [2, 2], l: [2, 4] },
};

const fail = (error: ErrorCode) => ({ ok: false as const, error });

// ---------- Grid (G1-G5) ----------

/** G1 */
export function deviceClass(width: number): Device {
  return width >= 1100 ? "desktop" : width >= 720 ? "tablet" : "phone";
}

/** G1 */
export function columns(device: Device): number {
  return COLUMNS[device];
}

/** G2. Returns undefined for an unknown preset. */
export function presetSize(device: Device, preset: Preset): { w: number; h: number } | undefined {
  const p = Object.hasOwn(PRESETS[device], preset) ? PRESETS[device][preset] : undefined;
  return p && { w: p[0], h: p[1] };
}

const num = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)) + 0; // +0 drops -0

/** G3 (minW/minH raise the lower bounds for G6 resize). */
export function clampItem(item: Item, device: Device, minW = 1, minH = 1): Item {
  const cols = COLUMNS[device];
  const w = clampN(num(item.w, 1), minW, cols);
  const h = clampN(num(item.h, 2), minH, MAX_H);
  const { held: _held, ...extra } = item;
  return { ...extra, id: item.id, x: clampN(num(item.x, 0), 0, cols - w), y: clampN(num(item.y, 0), 0, MAX_Y), w, h };
}

const overlaps = (a: Item, b: Item) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const byYX = (a: Item, b: Item) => a.y - b.y || a.x - b.x;

/** G4. Settling may push items below y=200; the G3 cap applies to placed values only. */
export function settle(items: readonly Item[], placedId?: string): Item[] {
  const order = [...items].sort(byYX);
  const p = order.findIndex((i) => i.id === placedId);
  if (p > 0) order.unshift(...order.splice(p, 1));
  const out: Item[] = [];
  for (const it of order) {
    if (it.id === placedId) { out.push({ ...it }); continue; }
    let y = 0;
    while (out.some((o) => overlaps({ ...it, y }, o))) y++;
    out.push({ ...it, y });
  }
  return out;
}

/** G5 scan: y from 0, within a row x from 0. w must be <= columns. */
export function firstFreeCell(items: readonly Item[], w: number, h: number, cols: number): { x: number; y: number } {
  for (let y = 0; ; y++)
    for (let x = 0; x + w <= cols; x++)
      if (!items.some((o) => overlaps({ id: "", x, y, w, h }, o))) return { x, y };
}

/** G5: settle the existing items, then add the new one at the first free cell. */
function addByG5(items: readonly Item[], id: string, w: number, h: number, device: Device): Item[] {
  const settled = settle(items);
  return [...settled, { id, ...firstFreeCell(settled, w, h, COLUMNS[device]), w, h }];
}

function addExistingByG5(items: readonly Item[], item: Item, w: number, h: number, device: Device): Item[] {
  const settled = settle(items);
  const cell = firstFreeCell(settled, w, h, COLUMNS[device]);
  const { held: _held, ...extra } = item;
  return [...settled, { ...extra, id: item.id, ...cell, w, h }];
}

// ---------- Unavailable widgets (U1, U4) ----------

/**
 * U1 + U4 + U6: the visible layout of a stored device layout. Available items marked `held`
 * are the returning ones. Visible items come back without the mark. Reading changes nothing.
 */
export function visibleItems(stored: readonly Item[], device: Device, available: Iterable<string>): Item[] {
  const avail = new Set(available);
  const out = settle(stored.filter((i) => avail.has(i.id) && !i.held).map((i) => clampItem(i, device)));
  for (const r of stored) {
    if (!avail.has(r.id) || !r.held) continue;
    const c = clampItem(r, device);
    out.push(out.some((o) => overlaps(c, o)) ? { ...c, ...firstFreeCell(out, c.w, c.h, COLUMNS[device]) } : c);
  }
  return out;
}

/** U1 for one board. */
export function visibleLayout(
  board: Board, device: Device, available: Iterable<string>,
): Item[] {
  return visibleItems(board.layouts[device], device, available);
}

// ---------- Loading (W1, W2, G11) ----------

const emptyLayouts = (): Layouts => ({ desktop: [], tablet: [], phone: [] });

const isRecord = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const has = (v: object, k: string) => Object.prototype.hasOwnProperty.call(v, k);
const issue = (recovery: LoadRecovery[], path: string, reason: string, value: unknown) => {
  recovery.push({ path, reason, value });
};

function loadLayouts(raw: unknown, path: string, recovery: LoadRecovery[]): Layouts {
  if (raw !== undefined && !isRecord(raw)) {
    issue(recovery, path, "invalid_layouts_container", raw);
    return emptyLayouts();
  }
  const src = isRecord(raw) ? raw : {};
  const out: Record<string, unknown> = { ...src };
  for (const d of DEVICES) {
    if (!Array.isArray(src[d])) {
      if (has(src, d)) issue(recovery, `${path}.${d}`, "invalid_layout_array", src[d]);
      out[d] = [];
      continue;
    }
    const seen = new Set<string>();
    const items: Item[] = [];
    for (let index = 0; index < src[d].length; index++) {
      const it: unknown = src[d][index];
      const itemPath = `${path}.${d}[${index}]`;
      if (!isRecord(it) || typeof it.id !== "string" || it.id === "") {
        issue(recovery, itemPath, "invalid_widget_item", it);
        continue;
      }
      if (seen.has(it.id)) {
        issue(recovery, itemPath, "duplicate_widget_id", it);
        continue; // G11: first is active; the repeated record is retained in recovery.
      }
      seen.add(it.id);
      const normalized = clampItem(it as Item, d);
      if (["x", "y", "w", "h"].some((key) => !has(it, key) || !Object.is(it[key], normalized[key])))
        issue(recovery, itemPath, "widget_geometry_normalized", it);
      if (has(it, "held") && it.held !== true)
        issue(recovery, `${itemPath}.held`, "invalid_held_marker_normalized", it.held);
      items.push(it.held === true ? { ...normalized, held: true } : normalized); // U6: load keeps the mark.
    }
    out[d] = items; // G10: preserve over-limit stored layouts; edits refuse further additions.
  }
  return out as Layouts;
}

function uniqueBoardId(base: string, used: Set<string>, reserved: Set<string>, duplicate: boolean): string {
  const stem = duplicate ? `${base}~duplicate` : "recovered-board";
  for (let n = duplicate ? 2 : 1; ; n++) {
    const id = duplicate ? `${stem}-${n}` : `${stem}-${n}`;
    if (!used.has(id) && !reserved.has(id)) return id;
  }
}

/** Turns stored input into a usable State without discarding source data (W1, W2, G3, G11; `main` first). */
export function loadState(raw: unknown): State {
  if (!isRecord(raw)) {
    const recovery: LoadRecovery[] = [];
    issue(recovery, "$", "invalid_state_normalized", raw);
    return { version: 0, active: MAIN, boards: [{ id: MAIN, name: "Main", layouts: emptyLayouts() }], loadRecovery: recovery };
  }
  const src = raw;
  const recovery: LoadRecovery[] = Array.isArray(src.loadRecovery) ? [...src.loadRecovery] as LoadRecovery[] : [];
  if (has(src, "loadRecovery") && !Array.isArray(src.loadRecovery))
    issue(recovery, "$.loadRecovery", "invalid_recovery_list", src.loadRecovery);

  const rawBoards = src.boards;
  if (has(src, "boards") && !Array.isArray(rawBoards)) issue(recovery, "$.boards", "invalid_boards_array", rawBoards);
  const boards: Board[] = [];
  const inputBoards: unknown[] = Array.isArray(rawBoards) ? rawBoards : [];
  const reserved = new Set(inputBoards.filter(isRecord).map((b) => b.id).filter((id): id is string => typeof id === "string" && id !== ""));
  const used = new Set<string>();
  for (let index = 0; index < inputBoards.length; index++) {
    const b: unknown = inputBoards[index];
    const boardPath = `$.boards[${index}]`;
    if (!isRecord(b)) {
      issue(recovery, boardPath, "invalid_board_record", b);
      continue;
    }
    const originalId = b.id;
    const validId = typeof originalId === "string" && originalId !== "";
    const duplicate = validId && used.has(originalId);
    let id: string;
    if (validId && !duplicate) id = originalId;
    else {
      const base = validId ? originalId : "recovered-board";
      id = uniqueBoardId(base, used, reserved, !!duplicate);
      issue(recovery, `${boardPath}.id`, duplicate ? "duplicate_board_id_rekeyed" : "invalid_board_id_rekeyed", originalId);
    }
    used.add(id);

    let name = "";
    if (typeof b.name === "string") {
      name = b.name.trim();
      if (name !== b.name) issue(recovery, `${boardPath}.name`, "board_name_trimmed", b.name);
    } else if (has(b, "name")) issue(recovery, `${boardPath}.name`, "invalid_board_name_normalized", b.name);
    boards.push({ ...b, id, name, layouts: loadLayouts(b.layouts, `${boardPath}.layouts`, recovery) });
  }
  const at = boards.findIndex((b) => b.id === MAIN);
  const main = at >= 0 ? boards.splice(at, 1)[0] : { id: MAIN, name: "Main", layouts: emptyLayouts() };
  if (!main.name) {
    if (has(main, "name")) issue(recovery, "$.boards[main].name", "empty_main_name_normalized", main.name);
    main.name = "Main";
  }
  boards.unshift(main);

  const version = Number.isInteger(src.version) ? src.version as number : 0;
  if (has(src, "version") && !Number.isInteger(src.version)) issue(recovery, "$.version", "invalid_version_normalized", src.version);
  const activeExists = typeof src.active === "string" && boards.some((b) => b.id === src.active);
  if (has(src, "active") && !activeExists) issue(recovery, "$.active", "unknown_active_board_normalized", src.active);
  const result: State = {
    ...src,
    version,
    active: activeExists ? src.active as string : MAIN,
    boards,
  };
  if (recovery.length || has(src, "loadRecovery")) result.loadRecovery = recovery;
  else delete result.loadRecovery;
  return result;
}

// ---------- Workspaces (W3-W8, V1) ----------

const bump = (state: State, patch: Partial<State>) =>
  ({ ok: true as const, state: { ...state, ...patch, version: state.version + 1 } });

/** W5: trimmed name, or undefined when empty or over 40 characters. */
export function cleanName(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const t = name.trim();
  const len = [...t].length;
  return len >= 1 && len <= MAX_NAME ? t : undefined;
}

function validateName(
  name: unknown,
): { ok: true; name: string } | { ok: false; error: ErrorCode } {
  if (typeof name !== "string") return fail("invalid_name");
  const t = name.trim();
  const len = [...t].length;
  if (len < 1) return fail("empty_name");
  if (len > MAX_NAME) return fail("name_too_long");
  return { ok: true, name: t };
}

/** W4 */
export function defaultName(state: State): string {
  for (let n = 2; ; n++) if (!state.boards.some((b) => b.name === `Workspace ${n}`)) return `Workspace ${n}`;
}

/** W3, W4, W5, W6 */
export function createBoard(state: State, o: { baseVersion: number; id: string; name?: string }): Result {
  if (o.baseVersion !== state.version) return fail("conflict");
  if (typeof o.id !== "string" || o.id === "") return fail("invalid_id");
  if (state.boards.some((b) => b.id === o.id)) return fail("id_taken");
  if (state.boards.length >= MAX_BOARDS) return fail("too_many_boards");
  let name: string;
  if (o.name === undefined) {
    name = defaultName(state);
  } else {
    const checked = validateName(o.name);
    if (!checked.ok) return checked;
    name = checked.name;
  }
  return bump(state, { boards: [...state.boards, { id: o.id, name, layouts: emptyLayouts() }], active: o.id });
}

/** W5 */
export function renameBoard(state: State, o: { baseVersion: number; id: string; name: string }): Result {
  if (o.baseVersion !== state.version) return fail("conflict");
  if (!state.boards.some((b) => b.id === o.id)) return fail("not_found");
  const checked = validateName(o.name);
  if (!checked.ok) return checked;
  return bump(state, { boards: state.boards.map((b) => (b.id === o.id ? { ...b, name: checked.name } : b)) });
}

/** W7 */
export function deleteBoard(state: State, o: { baseVersion: number; id: string }): Result {
  if (o.baseVersion !== state.version) return fail("conflict");
  if (o.id === MAIN) return fail("main_protected");
  if (!state.boards.some((b) => b.id === o.id)) return fail("not_found");
  return bump(state, {
    boards: state.boards.filter((b) => b.id !== o.id),
    active: state.active === o.id ? MAIN : state.active,
  });
}

/** W8: makes the board at position 1..9 active and returns it. Selecting the active board changes nothing. */
export function selectBoard(state: State, o: { baseVersion: number; position: number }): Result<{ board: Board }> {
  if (o.baseVersion !== state.version) return fail("conflict");
  const board = Number.isInteger(o.position) && o.position >= 1 && o.position <= 9
    ? state.boards[o.position - 1] : undefined;
  if (!board) return fail("not_found");
  if (board.id === state.active) return { ok: true, state, board };
  return { ...bump(state, { active: board.id }), board };
}

/** W9: select a workspace by its stable id; unlike the shortcut position API this has no 1..9 limit. */
export function selectBoardById(state: State, o: { baseVersion: number; id: string }): Result<{ board: Board }> {
  if (o.baseVersion !== state.version) return fail("conflict");
  const board = state.boards.find((b) => b.id === o.id);
  if (!board) return fail("not_found");
  if (board.id === state.active) return { ok: true, state, board };
  return { ...bump(state, { active: board.id }), board };
}

// ---------- Layout edits (G6-G10, U2-U5) ----------

export interface EditBase {
  baseVersion: number;
  board: string;
  device: Device;
  /** Widget ids available now. */
  available: Iterable<string>;
}

interface Ctx { visible: Item[]; hidden: Item[]; avail: Set<string> }

const withLayouts = (state: State, id: string, patch: Partial<Layouts>) =>
  state.boards.map((b) => (b.id === id ? { ...b, layouts: { ...b.layouts, ...patch } } : b));

const ITEM_FIELDS = new Set(["id", "x", "y", "w", "h", "held"]);
function mergeMovedMetadata(source: Item | undefined, destination: Item, recovery: LoadRecovery[], path: string): Item {
  if (!source) return destination;
  for (const [key, value] of Object.entries(source)) {
    if (!ITEM_FIELDS.has(key) && has(destination, key) && !Object.is(destination[key], value))
      issue(recovery, `${path}.${key}`, "conflicting_unknown_item_field_on_move", { source: value, destination: destination[key] });
  }
  const { held: _held, ...sourceExtra } = source;
  return { ...sourceExtra, ...destination };
}

/** U6: unavailable items as a successful edit stores them, marked `held` (the only change U2 allows). */
const holdHidden = (stored: readonly Item[], avail: Set<string>): Item[] =>
  stored.filter((i) => !avail.has(i.id)).map((i) => ({ ...i, held: true }));

/** Runs one edit on the visible layout and saves visible + unavailable (U3). `null` = nothing changes. */
function editLayout(state: State, o: EditBase, change: (c: Ctx) => Item[] | ErrorCode | null): Result {
  if (o.baseVersion !== state.version) return fail("conflict");
  const board = state.boards.find((b) => b.id === o.board);
  if (!board || !DEVICES.includes(o.device)) return fail("not_found");
  const avail = new Set(o.available);
  const stored = board.layouts[o.device];
  const hidden = holdHidden(stored, avail);
  const next = change({ visible: visibleItems(stored, o.device, avail), hidden, avail });
  if (typeof next === "string") return fail(next);
  if (next === null) return { ok: true, state };
  return bump(state, { boards: withLayouts(state, board.id, { [o.device]: [...next, ...hidden] }) });
}

/** U5: the visible item, or why it can't be edited. */
function target(c: Ctx, id: string): Item | ErrorCode {
  return c.visible.find((i) => i.id === id) ?? (c.hidden.some((i) => i.id === id) ? "unavailable" : "not_found");
}

/** G5, G10 */
export function addItem(state: State, o: EditBase & { id: string; preset: Preset }): Result {
  return editLayout(state, o, (c) => {
    if (typeof o.id !== "string" || o.id === "") return "invalid_id";
    if (!c.avail.has(o.id)) return "unavailable";
    if (c.visible.some((i) => i.id === o.id)) return "already_present";
    const size = presetSize(o.device, o.preset);
    if (!size) return "invalid_preset";
    if (c.visible.length + c.hidden.length >= MAX_ITEMS) return "layout_full";
    return addByG5(c.visible, o.id, size.w, size.h, o.device);
  });
}

/** G6 move */
export function moveItem(state: State, o: EditBase & { id: string; x: number; y: number }): Result {
  return editLayout(state, o, (c) => {
    const t = target(c, o.id);
    if (typeof t === "string") return t;
    const placed = clampItem({ ...t, x: o.x, y: o.y }, o.device);
    return settle(c.visible.map((i) => (i.id === o.id ? placed : i)), o.id);
  });
}

/** G6 resize: h >= 2, w >= 2 (phone w >= 1). */
export function resizeItem(state: State, o: EditBase & { id: string; w: number; h: number }): Result {
  return editLayout(state, o, (c) => {
    const t = target(c, o.id);
    if (typeof t === "string") return t;
    const placed = clampItem({ ...t, w: o.w, h: o.h }, o.device, o.device === "phone" ? 1 : 2, 2);
    return settle(c.visible.map((i) => (i.id === o.id ? placed : i)), o.id);
  });
}

/** G7 */
export function removeItem(state: State, o: EditBase & { id: string }): Result {
  return editLayout(state, o, (c) => {
    const t = target(c, o.id);
    if (typeof t === "string") return t;
    return settle(c.visible.filter((i) => i.id !== o.id));
  });
}

/** G8. Swapped positions are clamped (G3) so a wider item stays inside the grid. */
export function swapItem(state: State, o: EditBase & { id: string; direction: "prev" | "next" }): Result {
  return editLayout(state, o, (c) => {
    const t = target(c, o.id);
    if (typeof t === "string") return t;
    const order = [...c.visible].sort(byYX);
    const i = order.findIndex((x) => x.id === o.id);
    const n = order[i + (o.direction === "prev" ? -1 : 1)];
    if (!n) return null;
    const a = clampItem({ ...t, x: n.x, y: n.y }, o.device);
    const b = clampItem({ ...n, x: t.x, y: t.y }, o.device);
    return settle(order.map((x) => (x.id === t.id ? a : x.id === n.id ? b : x)), t.id);
  });
}

/** M1-M4 */
export function moveWidgetToBoard(state: State, o: {
  baseVersion: number; from: string; to: string; id: string; preset: Preset;
  available: Iterable<string>;
}): Result {
  if (o.baseVersion !== state.version) return fail("conflict");
  const src = state.boards.find((b) => b.id === o.from);
  const dst = state.boards.find((b) => b.id === o.to);
  if (!src || !dst) return fail("not_found");
  if (src === dst) return fail("same_board");
  const avail = new Set(o.available);
  if (!DEVICES.some((d) => src.layouts[d].some((i) => i.id === o.id))) return fail("not_found");
  if (!avail.has(o.id)) return fail("unavailable"); // U5
  const srcPatch: Partial<Layouts> = {};
  const dstPatch: Partial<Layouts> = {};
  const recovery = [...(state.loadRecovery ?? [])];
  for (const d of DEVICES) {
    const split = (b: Board) => ({
      visible: visibleItems(b.layouts[d], d, avail),
      hidden: holdHidden(b.layouts[d], avail),
    });
    const sourceItem = split(src).visible.find((i) => i.id === o.id);
    if (src.layouts[d].some((i) => i.id === o.id)) {
      const s = split(src);
      srcPatch[d] = [...settle(s.visible.filter((i) => i.id !== o.id)), ...s.hidden];
    }
    const existing = dst.layouts[d].find((i) => i.id === o.id);
    if (existing) {
      if (existing.held && avail.has(o.id)) {
        // M3 keeps the destination cell/size unless U4 must move a returning collision.
        const t = split(dst), returning = t.visible.find((i) => i.id === o.id);
        if (returning) {
          const moved = mergeMovedMetadata(sourceItem, returning, recovery, `$.boards[${dst.id}].layouts.${d}.${o.id}`);
          dstPatch[d] = [...t.visible.map((i) => i.id === o.id ? moved : i), ...t.hidden];
        }
      } else {
        const kept = mergeMovedMetadata(sourceItem, existing, recovery, `$.boards[${dst.id}].layouts.${d}.${o.id}`);
        // M3: retain the existing copy's cell and dimensions, while preserving unknown metadata.
        dstPatch[d] = dst.layouts[d].map((i) => i.id === o.id ? kept : !avail.has(i.id) && i.held !== true ? { ...i, held: true } : i);
      }
      continue;
    }
    const size = presetSize(d, o.preset);
    if (!size) return fail("invalid_preset");
    if (dst.layouts[d].length >= MAX_ITEMS) return fail("layout_full"); // M4
    const t = split(dst);
    dstPatch[d] = [...(sourceItem
      ? addExistingByG5(t.visible, sourceItem, size.w, size.h, d)
      : addByG5(t.visible, o.id, size.w, size.h, d)), ...t.hidden];
  }
  return bump(state, {
    ...(recovery.length ? { loadRecovery: recovery } : {}),
    boards: withLayouts({ ...state, boards: withLayouts(state, src.id, srcPatch) }, dst.id, dstPatch),
  });
}

/**
 * R1: replaces the visible items of `main` on one device with the base widgets, in order, by G5.
 * Base widgets that are unavailable or repeated are skipped; stored unavailable items stay (U2).
 */
export function resetLayout(state: State, o: EditBase & { base: { id: string; preset: Preset }[] }): Result {
  return editLayout(state, o, (c) => {
    if (o.board !== MAIN) return "not_main";
    let items: Item[] = [];
    const seen = new Set(c.hidden.map((i) => i.id));
    for (const b of o.base) {
      if (seen.has(b.id) || !c.avail.has(b.id)) continue;
      seen.add(b.id);
      const size = presetSize(o.device, b.preset);
      if (!size) return "invalid_preset";
      if (items.length + c.hidden.length >= MAX_ITEMS) return "layout_full";
      const prior = c.visible.find((item) => item.id === b.id);
      const next = addByG5(items, b.id, size.w, size.h, o.device);
      if (prior) {
        const added = next[next.length - 1];
        next[next.length - 1] = { ...prior, ...added };
      }
      items = next;
    }
    return items;
  });
}

// ---------- CAESAR default boards (C1, C2) ----------

/** The built-in CAESAR set, in order. `main` is the one board every state already has. Calendar and backup have no real API, so they are not listed. */
export const CAESAR_BOARDS: readonly { id: string; name: string; widgets: readonly string[] }[] = [
  { id: MAIN, name: "Main", widgets: ["caesar-engines", "caesar-notes", "caesar-knowledge"] },
  { id: "caesar-board-daily", name: "Daily", widgets: ["caesar-approvals", "caesar-running"] },
  { id: "caesar-board-content-studio", name: "Content Studio", widgets: [] },
  { id: "caesar-board-web-studio", name: "Web Studio", widgets: [] },
  { id: "caesar-board-home", name: "Home", widgets: ["caesar-engines", "caesar-notes", "caesar-knowledge"] },
  { id: "caesar-board-dev", name: "Dev", widgets: ["caesar-running", "caesar-conversations"] },
  { id: "caesar-board-knowledge", name: "Knowledge", widgets: ["caesar-notes", "caesar-knowledge", "caesar-conversations"] },
  { id: "caesar-board-team-ops", name: "Team Ops", widgets: ["caesar-crew", "caesar-running", "caesar-approvals"] },
  { id: "caesar-board-system", name: "System", widgets: ["caesar-engines", "caesar-machine"] },
];

/** The phone grid is two columns wide, so a widget gets the tall preset there to keep its summary readable. */
const CAESAR_PRESET: Record<Device, Preset> = { desktop: "m", tablet: "m", phone: "l" };

function caesarLayouts(widgets: readonly string[]): Layouts {
  const out = emptyLayouts();
  for (const d of DEVICES) {
    const size = presetSize(d, CAESAR_PRESET[d])!;
    out[d] = widgets.reduce<Item[]>((items, id) => addByG5(items, id, size.w, size.h, d), []);
  }
  return out;
}

/**
 * C1: the boards of `state` plus the CAESAR ones: a missing board is created, an empty `main` is filled,
 * and anything the user already has stays untouched. The 20-board cap applies; boards that don't fit are left out.
 */
function withCaesarBoards(state: State): { boards: Board[]; added: number; skipped: number } {
  const have = new Set(state.boards.map((b) => b.id));
  let room = MAX_BOARDS - state.boards.length, skipped = 0, added = 0;
  const boards = state.boards.map((b) => {
    if (b.id !== MAIN || !DEVICES.every((d) => b.layouts[d].length === 0)) return b;
    added++;
    return { ...b, layouts: { ...b.layouts, ...caesarLayouts(CAESAR_BOARDS[0]!.widgets) } };
  });
  for (const def of CAESAR_BOARDS) {
    if (have.has(def.id)) continue;
    if (room-- <= 0) { skipped++; continue; }
    added++;
    boards.push({ id: def.id, name: def.name, layouts: caesarLayouts(def.widgets) });
  }
  return { boards, added, skipped };
}

/** C2: a fresh install starts with the CAESAR set (version 0, `main` active). */
export function caesarState(): State {
  const blank: State = { version: 0, active: MAIN, boards: [{ id: MAIN, name: "Main", layouts: emptyLayouts() }] };
  return { ...blank, boards: withCaesarBoards(blank).boards };
}

/** C1: adds the missing CAESAR boards to an existing state. Nothing to add changes nothing; no room at all is `too_many_boards`. */
export function addCaesarBoards(state: State, o: { baseVersion: number }): Result {
  if (o.baseVersion !== state.version) return fail("conflict");
  const r = withCaesarBoards(state);
  if (r.added === 0) return r.skipped ? fail("too_many_boards") : { ok: true, state };
  return bump(state, { boards: r.boards });
}
