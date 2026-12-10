import { describe, expect, test } from "bun:test";
import {
  CAESAR_BOARDS, MAX_BOARDS, addCaesarBoards, addItem, caesarState, clampItem, columns, createBoard, defaultName, deleteBoard, deviceClass, loadState,
  moveItem, moveWidgetToBoard, presetSize, removeItem, renameBoard, resetLayout, resizeItem,
  selectBoard, selectBoardById, settle, swapItem, visibleItems, visibleLayout, type Device, type Item, type Result, type State,
} from "../src/index";

const I = (id: string, x: number, y: number, w: number, h: number): Item => ({ id, x, y, w, h });
const lay = (desktop: Item[] = [], tablet: Item[] = [], phone: Item[] = []) => ({ desktop, tablet, phone });
const st = (boards: any[] = [], version = 0, active = "main"): State => loadState({ version, active, boards });
const ok = (r: Result<any>): State => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
  return r.state;
};
const board = (s: State, id: string) => s.boards.find((b) => b.id === id)!;
const stored = (s: State, id: string, d: Device) => board(s, id).layouts[d];
const ids = (n: number, p = "w") => Array.from({ length: n }, (_, i) => `${p}${i}`);
/** n items 1x2 packed 12 per row, for filling a desktop layout. */
const many = (n: number, p = "w") => ids(n, p).map((id, i) => I(id, i % 12, Math.floor(i / 12) * 2, 1, 2));
/** U6 mark, and the item without it. */
const held = (i: Item): Item => ({ ...i, held: true });
const bare = ({ held: _, ...i }: Item): Item => i;
const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === "object") { Object.values(o).forEach(deepFreeze); Object.freeze(o); }
  return o;
};
const edit = <Extra extends object>(s: State, extra: Extra, avail: string[] = ["a", "b", "c", "d", "h", "x", "z", "w"]) =>
  ({ baseVersion: s.version, board: "main", device: "desktop" as Device, available: avail, ...extra });

describe("Workspaces", () => {
  test("W1 loading a state without main adds it first, named Main, with empty layouts", () => {
    expect(loadState({}).boards).toEqual([{ id: "main", name: "Main", layouts: lay() }]);
    const s = st([{ id: "b1", name: "One", layouts: lay() }]);
    expect(s.boards.map((b) => b.id)).toEqual(["main", "b1"]);
    expect(s.boards[0]).toEqual({ id: "main", name: "Main", layouts: lay() });
  });

  test("W1 a main with an empty name is named Main, and main is moved first", () => {
    const s = st([{ id: "b1", name: "One", layouts: lay() }, { id: "main", name: "", layouts: lay([I("a", 0, 0, 4, 2)]) }]);
    expect(s.boards[0].id).toBe("main");
    expect(s.boards[0].name).toBe("Main");
    expect(s.boards[0].layouts.desktop).toEqual([I("a", 0, 0, 4, 2)]);
    expect(st([{ id: "main", name: "Home", layouts: lay() }]).boards[0].name).toBe("Home");
  });

  test("W2 an active id that matches no board becomes main", () => {
    expect(st([], 0, "nope").active).toBe("main");
    expect(st([{ id: "b1", name: "One", layouts: lay() }], 0, "b1").active).toBe("b1");
  });

  test("W3 create puts the new board last with empty layouts and makes it active", () => {
    const s = ok(createBoard(st([{ id: "b1", name: "One", layouts: lay() }]), { baseVersion: 0, id: "b2", name: "Two" }));
    expect(s.boards.map((b) => b.id)).toEqual(["main", "b1", "b2"]);
    expect(s.boards[2]).toEqual({ id: "b2", name: "Two", layouts: lay() });
    expect(s.active).toBe("b2");
  });

  test("W3 create refuses an id already in use", () => {
    const s = st([{ id: "b1", name: "One", layouts: lay() }]);
    expect(createBoard(s, { baseVersion: 0, id: "b1" })).toEqual({ ok: false, error: "id_taken" });
    expect(createBoard(s, { baseVersion: 0, id: "main" })).toEqual({ ok: false, error: "id_taken" });
  });

  test("W4 the default name is Workspace N with the smallest free N >= 2", () => {
    expect(defaultName(st())).toBe("Workspace 2");
    const s = st([{ id: "b", name: "Workspace 2", layouts: lay() }, { id: "c", name: "Workspace 4", layouts: lay() }]);
    expect(defaultName(s)).toBe("Workspace 3");
    expect(board(ok(createBoard(s, { baseVersion: 0, id: "n" })), "n").name).toBe("Workspace 3");
    expect(defaultName(st([{ id: "main", name: "Workspace 1", layouts: lay() }]))).toBe("Workspace 2");
  });

  test("W5 names are trimmed; empty or over 40 Unicode code points is refused with specific errors on create", () => {
    const s = st();
    expect(board(ok(createBoard(s, { baseVersion: 0, id: "d" })), "d").name).toBe("Workspace 2");
    expect(board(ok(createBoard(s, { baseVersion: 0, id: "b", name: "  Ops  " })), "b").name).toBe("Ops");
    expect(board(ok(createBoard(s, { baseVersion: 0, id: "b", name: "x".repeat(40) })), "b").name).toBe("x".repeat(40));
    expect(board(ok(createBoard(s, { baseVersion: 0, id: "b", name: `  ${"x".repeat(40)}  ` })), "b").name).toBe("x".repeat(40));
    expect(board(ok(createBoard(s, { baseVersion: 0, id: "b", name: "😀".repeat(40) })), "b").name).toBe("😀".repeat(40));
    for (const name of ["", "   ", "\t\n "])
      expect(createBoard(s, { baseVersion: 0, id: "b", name })).toEqual({ ok: false, error: "empty_name" });
    for (const name of ["x".repeat(41), "ą".repeat(41), "😀".repeat(41)])
      expect(createBoard(s, { baseVersion: 0, id: "b", name })).toEqual({ ok: false, error: "name_too_long" });
  });

  test("W5 names are trimmed; empty or over 40 Unicode code points is refused with specific errors on rename", () => {
    const s = st([{ id: "b", name: "Old", layouts: lay() }]);
    expect(board(ok(renameBoard(s, { baseVersion: 0, id: "b", name: " New " })), "b").name).toBe("New");
    expect(board(ok(renameBoard(s, { baseVersion: 0, id: "b", name: "y".repeat(40) })), "b").name).toBe("y".repeat(40));
    expect(board(ok(renameBoard(s, { baseVersion: 0, id: "b", name: `  ${"y".repeat(40)}  ` })), "b").name).toBe("y".repeat(40));
    expect(board(ok(renameBoard(s, { baseVersion: 0, id: "b", name: "🚀".repeat(40) })), "b").name).toBe("🚀".repeat(40));
    for (const name of ["", "  ", "\t\n "])
      expect(renameBoard(s, { baseVersion: 0, id: "b", name })).toEqual({ ok: false, error: "empty_name" });
    for (const name of ["y".repeat(41), "ż".repeat(41), "🚀".repeat(41)])
      expect(renameBoard(s, { baseVersion: 0, id: "b", name })).toEqual({ ok: false, error: "name_too_long" });
  });

  test("W6 at most 20 boards including main", () => {
    let s = st();
    for (let i = 2; i <= 20; i++) s = ok(createBoard(s, { baseVersion: s.version, id: `b${i}` }));
    expect(s.boards.length).toBe(20);
    expect(createBoard(s, { baseVersion: s.version, id: "b21" })).toEqual({ ok: false, error: "too_many_boards" });
  });

  test("W6 loading keeps every over-limit board and refuses another create", () => {
    const boards = [{ id: "main", name: "Main", layouts: lay() }, ...Array.from({ length: 20 }, (_, i) => ({ id: `b${i}`, name: `B${i}`, layouts: lay() }))];
    const s = loadState({ boards });
    expect(s.boards).toHaveLength(21);
    expect(s.boards.map((b) => b.id)).toContain("b19");
    expect(createBoard(s, { baseVersion: s.version, id: "extra" })).toEqual({ ok: false, error: "too_many_boards" });
  });

  test("loading repeated board ids keeps each board under deterministic unique ids", () => {
    const s = st([
      { id: "main", name: "Main", layouts: lay() },
      { id: "b", name: "First", layouts: lay() },
      { id: "b", name: "Second", layouts: lay() },
      { id: "b~duplicate-2", name: "Reserved", layouts: lay() },
    ]);
    expect(s.boards.map((b) => b.id)).toEqual(["main", "b", "b~duplicate-3", "b~duplicate-2"]);
    expect(s.boards.map((b) => b.name)).toEqual(["Main", "First", "Second", "Reserved"]);
    expect(s.loadRecovery).toContainEqual({ path: "$.boards[2].id", reason: "duplicate_board_id_rekeyed", value: "b" });
  });

  test("W7 delete refuses main", () => {
    expect(deleteBoard(st(), { baseVersion: 0, id: "main" })).toEqual({ ok: false, error: "main_protected" });
  });

  test("W7 deleting the active board makes main active; deleting another keeps the active one", () => {
    const s = st([{ id: "b", name: "B", layouts: lay() }, { id: "c", name: "C", layouts: lay() }], 0, "b");
    const del = ok(deleteBoard(s, { baseVersion: 0, id: "b" }));
    expect(del.boards.map((b) => b.id)).toEqual(["main", "c"]);
    expect(del.active).toBe("main");
    expect(ok(deleteBoard(s, { baseVersion: 0, id: "c" })).active).toBe("b");
  });

  test("W8 select by position 1..9 returns the board there, or is refused when none exists", () => {
    let s = st([{ id: "b", name: "B", layouts: lay() }]);
    const r = selectBoard(s, { baseVersion: 0, position: 2 });
    expect(r.ok && r.board.id).toBe("b");
    expect(ok(r).active).toBe("b");
    expect(selectBoard(s, { baseVersion: 0, position: 3 })).toEqual({ ok: false, error: "not_found" });
    const one = selectBoard(s, { baseVersion: 0, position: 1 });
    expect(one.ok && one.board.id).toBe("main");
    for (let i = 3; i <= 10; i++) s = ok(createBoard(s, { baseVersion: s.version, id: `b${i}` }));
    expect(s.boards.length).toBe(10);
    const nine = selectBoard(s, { baseVersion: s.version, position: 9 });
    expect(nine.ok && nine.board.id).toBe("b9");
    for (const position of [0, 10, 1.5])
      expect(selectBoard(s, { baseVersion: s.version, position })).toEqual({ ok: false, error: "not_found" });
  });

  test("W9 select by id reaches boards beyond position nine and rejects missing ids", () => {
    let s = st();
    for (let i = 2; i <= 20; i++) s = ok(createBoard(s, { baseVersion: s.version, id: `board-${i}` }));
    const chosen = selectBoardById(s, { baseVersion: s.version, id: "board-20" });
    expect(chosen.ok && chosen.board.id).toBe("board-20");
    expect(ok(chosen).active).toBe("board-20");
    const noop = selectBoardById(ok(chosen), { baseVersion: chosen.ok ? chosen.state.version : -1, id: "board-20" });
    expect(noop.ok && noop.state.version).toBe(chosen.ok ? chosen.state.version : -1);
    expect(selectBoardById(s, { baseVersion: s.version, id: "missing" })).toEqual({ ok: false, error: "not_found" });
    expect(selectBoardById(s, { baseVersion: s.version - 1, id: "board-20" })).toEqual({ ok: false, error: "conflict" });
  });
});

describe("Versions", () => {
  const base = () => deepFreeze(st([
    { id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 2)], [I("a", 0, 0, 4, 2)], [I("a", 0, 0, 2, 2)]) },
    { id: "o", name: "Other", layouts: lay() },
  ], 5));
  const ops: [string, (s: State, v: number) => Result<any>][] = [
    ["create", (s, v) => createBoard(s, { baseVersion: v, id: "n" })],
    ["rename", (s, v) => renameBoard(s, { baseVersion: v, id: "o", name: "X" })],
    ["delete", (s, v) => deleteBoard(s, { baseVersion: v, id: "o" })],
    ["select", (s, v) => selectBoard(s, { baseVersion: v, position: 2 })],
    ["selectById", (s, v) => selectBoardById(s, { baseVersion: v, id: "o" })],
    ["add", (s, v) => addItem(s, { ...edit(s, { id: "c", preset: "s" }), baseVersion: v })],
    ["move", (s, v) => moveItem(s, { ...edit(s, { id: "a", x: 8, y: 0 }), baseVersion: v })],
    ["resize", (s, v) => resizeItem(s, { ...edit(s, { id: "a", w: 6, h: 3 }), baseVersion: v })],
    ["remove", (s, v) => removeItem(s, { ...edit(s, { id: "a" }), baseVersion: v })],
    ["swap", (s, v) => swapItem(s, { ...edit(s, { id: "a", direction: "next" }), baseVersion: v })],
    ["moveWidget", (s, v) => moveWidgetToBoard(s, { baseVersion: v, from: "main", to: "o", id: "a", preset: "m", available: ["a", "b"] })],
    ["reset", (s, v) => resetLayout(s, { ...edit(s, { base: [{ id: "c", preset: "l" }] }), baseVersion: v })],
  ];

  for (const [name, op] of ops) {
    test(`V1 ${name} with a matching baseVersion increases the version by 1 and leaves the input alone`, () => {
      const s = base();
      const before = JSON.stringify(s);
      const next = ok(op(s, 5));
      expect(next.version).toBe(6);
      expect(next).not.toEqual(s);
      expect(JSON.stringify(s)).toBe(before);
    });
    test(`V1 ${name} with a stale baseVersion is a conflict and nothing changes`, () => {
      const s = base();
      const before = JSON.stringify(s);
      for (const v of [4, 6]) expect(op(s, v)).toEqual({ ok: false, error: "conflict" });
      expect(JSON.stringify(s)).toBe(before);
    });
  }
});

describe("Grid", () => {
  test("G1 device class from width: >= 1100 desktop, >= 720 tablet, else phone; columns 12, 8, 2", () => {
    expect([1920, 1100, 1099, 720, 719, 0].map(deviceClass)).toEqual(["desktop", "desktop", "tablet", "tablet", "phone", "phone"]);
    expect((["desktop", "tablet", "phone"] as Device[]).map(columns)).toEqual([12, 8, 2]);
  });

  test("G2 size presets per device class", () => {
    for (const d of ["desktop", "tablet"] as Device[]) {
      expect(presetSize(d, "s")).toEqual({ w: 4, h: 2 });
      expect(presetSize(d, "m")).toEqual({ w: 4, h: 3 });
      expect(presetSize(d, "l")).toEqual({ w: 8, h: 4 });
    }
    expect(presetSize("phone", "s")).toEqual({ w: 1, h: 2 });
    expect(presetSize("phone", "m")).toEqual({ w: 2, h: 2 });
    expect(presetSize("phone", "l")).toEqual({ w: 2, h: 4 });
    const s = ok(addItem(st(), { ...edit(st(), { id: "a", preset: "l" }), device: "tablet" }));
    expect(stored(s, "main", "tablet")).toEqual([I("a", 0, 0, 8, 4)]);
  });

  test("G3 clamping ranges: w 1..columns, h 1..12, x 0..columns-w, y 0..200", () => {
    expect(clampItem(I("a", 0, 0, 0, 0), "desktop")).toEqual(I("a", 0, 0, 1, 1));
    expect(clampItem(I("a", 0, 0, 13, 13), "desktop")).toEqual(I("a", 0, 0, 12, 12));
    expect(clampItem(I("a", 9, 0, 4, 2), "desktop")).toEqual(I("a", 8, 0, 4, 2));
    expect(clampItem(I("a", 7, 0, 4, 2), "tablet")).toEqual(I("a", 4, 0, 4, 2));
    expect(clampItem(I("a", 5, 0, 3, 2), "phone")).toEqual(I("a", 0, 0, 2, 2));
    expect(clampItem(I("a", -3, -1, 4, 2), "desktop")).toEqual(I("a", 0, 0, 4, 2));
    expect(clampItem(I("a", 0, 201, 4, 2), "desktop")).toEqual(I("a", 0, 200, 4, 2));
    expect(clampItem(I("a", 0, 200, 4, 2), "desktop")).toEqual(I("a", 0, 200, 4, 2));
  });

  test("G3 non-integers are rounded", () => {
    expect(clampItem(I("a", 2.4, 3.6, 3.5, 2.49), "desktop")).toEqual(I("a", 2, 4, 4, 2));
    expect(Object.is(clampItem(I("a", -0.4, -0.2, 4, 2), "desktop").x, 0)).toBe(true);
  });

  test("G3 a value that is not a finite number becomes w=1, h=2, x=0, y=0", () => {
    expect(clampItem(I("a", NaN, Infinity, NaN, -Infinity), "desktop")).toEqual(I("a", 0, 0, 1, 2));
    expect(clampItem({ id: "a", x: "3", y: null, w: undefined, h: {} } as any, "desktop")).toEqual(I("a", 0, 0, 1, 2));
    expect(clampItem(I("a", 5, NaN, 4, 3), "desktop")).toEqual(I("a", 5, 0, 4, 3));
  });

  test("G4 the placed item keeps its cell and the others move down from y=0 until free", () => {
    const out = settle([I("a", 0, 0, 4, 2), I("b", 0, 0, 4, 2)], "b");
    expect(out).toEqual([I("b", 0, 0, 4, 2), I("a", 0, 2, 4, 2)]);
    expect(settle([I("p", 3, 7, 4, 2)], "p")).toEqual([I("p", 3, 7, 4, 2)]);
  });

  test("G4 items settle in (y, x) order and keep their x", () => {
    expect(settle([I("c", 0, 3, 4, 2), I("d", 2, 1, 4, 2), I("e", 6, 5, 2, 2)]))
      .toEqual([I("d", 2, 0, 4, 2), I("c", 0, 2, 4, 2), I("e", 6, 0, 2, 2)]);
    expect(settle([I("b", 4, 0, 4, 2), I("a", 0, 0, 4, 2)]).map((i) => i.id)).toEqual(["a", "b"]);
  });

  test("G5 adding settles the existing items, then uses the first free cell scanning y then x", () => {
    let s = st();
    const add = (id: string, preset: "s" | "m" | "l") => (s = ok(addItem(s, edit(s, { id, preset }))));
    add("a", "s");
    expect(stored(s, "main", "desktop")).toEqual([I("a", 0, 0, 4, 2)]);
    add("b", "m");
    add("c", "s");
    add("d", "s");
    expect(stored(s, "main", "desktop")).toEqual([I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 3), I("c", 8, 0, 4, 2), I("d", 0, 2, 4, 2)]);
    const floating = st([{ id: "main", name: "Main", layouts: lay([I("a", 0, 5, 4, 2)]) }]);
    expect(stored(ok(addItem(floating, edit(floating, { id: "b", preset: "s" }))), "main", "desktop"))
      .toEqual([I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 2)]);
  });

  test("G6 move clamps the new cell (G3) then settles with the item placed (G4)", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2), I("b", 0, 2, 4, 2)]) }]);
    expect(stored(ok(moveItem(s, edit(s, { id: "b", x: 0, y: 0 }))), "main", "desktop"))
      .toEqual([I("b", 0, 0, 4, 2), I("a", 0, 2, 4, 2)]);
    expect(stored(ok(moveItem(s, edit(s, { id: "a", x: 20, y: 300 }))), "main", "desktop"))
      .toEqual([I("a", 8, 200, 4, 2), I("b", 0, 0, 4, 2)]);
    expect(stored(ok(moveItem(s, edit(s, { id: "a", x: 1.6, y: 1 }))), "main", "desktop"))
      .toEqual([I("a", 2, 1, 4, 2), I("b", 0, 3, 4, 2)]);
  });

  test("G6 resize keeps h >= 2 and w >= 2, except phone where w >= 1", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("a", 8, 0, 4, 3)], [], [I("a", 0, 0, 2, 2)]) }]);
    expect(stored(ok(resizeItem(s, edit(s, { id: "a", w: 1, h: 1 }))), "main", "desktop")).toEqual([I("a", 8, 0, 2, 2)]);
    expect(stored(ok(resizeItem(s, edit(s, { id: "a", w: 20, h: 20 }))), "main", "desktop")).toEqual([I("a", 0, 0, 12, 12)]);
    expect(stored(ok(resizeItem(s, edit(s, { id: "a", w: 8, h: 4 }))), "main", "desktop")).toEqual([I("a", 4, 0, 8, 4)]);
    expect(stored(ok(resizeItem(s, edit(s, { id: "a", w: NaN, h: NaN }))), "main", "desktop")).toEqual([I("a", 8, 0, 2, 2)]);
    const phone = { ...edit(s, { id: "a", w: 1, h: 1 }), device: "phone" as Device };
    expect(stored(ok(resizeItem(s, phone)), "main", "phone")).toEqual([I("a", 0, 0, 1, 2)]);
  });

  test("G6 resize settles the others around the resized item", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2), I("b", 0, 2, 4, 2)]) }]);
    expect(stored(ok(resizeItem(s, edit(s, { id: "a", w: 4, h: 5 }))), "main", "desktop"))
      .toEqual([I("a", 0, 0, 4, 5), I("b", 0, 5, 4, 2)]);
  });

  test("G7 remove settles the rest", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2), I("b", 0, 2, 4, 2), I("c", 4, 4, 4, 2)]) }]);
    expect(stored(ok(removeItem(s, edit(s, { id: "a" }))), "main", "desktop")).toEqual([I("c", 4, 0, 4, 2), I("b", 0, 0, 4, 2)]);
    expect(removeItem(s, edit(s, { id: "zz" }))).toEqual({ ok: false, error: "not_found" });
  });

  test("G8 swap exchanges positions with the previous or next item in (y, x) order", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("c", 8, 0, 4, 2), I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 2)]) }]);
    const next = stored(ok(swapItem(s, edit(s, { id: "b", direction: "next" }))), "main", "desktop");
    expect(next).toEqual(expect.arrayContaining([I("a", 0, 0, 4, 2), I("b", 8, 0, 4, 2), I("c", 4, 0, 4, 2)]));
    const prev = stored(ok(swapItem(s, edit(s, { id: "b", direction: "prev" }))), "main", "desktop");
    expect(prev).toEqual(expect.arrayContaining([I("b", 0, 0, 4, 2), I("a", 4, 0, 4, 2), I("c", 8, 0, 4, 2)]));
  });

  test("G8 swap then settles with the item as the placed one", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2), I("b", 0, 2, 4, 3)]) }]);
    expect(stored(ok(swapItem(s, edit(s, { id: "b", direction: "prev" }))), "main", "desktop"))
      .toEqual([I("b", 0, 0, 4, 3), I("a", 0, 3, 4, 2)]);
  });

  test("G8 at either end nothing changes", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 2)]) }]);
    const first = swapItem(s, edit(s, { id: "a", direction: "prev" }));
    const last = swapItem(s, edit(s, { id: "b", direction: "next" }));
    expect(first).toEqual({ ok: true, state: s });
    expect(last).toEqual({ ok: true, state: s });
  });

  test("G9 an edit on one device class does not change the other two", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2)], [I("a", 4, 1, 4, 2)], [I("a", 0, 3, 2, 2)]) }]);
    for (const r of [
      addItem(s, edit(s, { id: "b", preset: "s" })),
      moveItem(s, edit(s, { id: "a", x: 5, y: 0 })),
      resizeItem(s, edit(s, { id: "a", w: 6, h: 6 })),
      removeItem(s, edit(s, { id: "a" })),
      resetLayout(s, edit(s, { base: [{ id: "c", preset: "m" }] })),
    ]) {
      const n = ok(r);
      expect(stored(n, "main", "tablet")).toEqual([I("a", 4, 1, 4, 2)]);
      expect(stored(n, "main", "phone")).toEqual([I("a", 0, 3, 2, 2)]);
    }
  });

  test("G10 at most 80 items per device layout; adding beyond is refused with layout_full", () => {
    const at79 = st([{ id: "main", name: "Main", layouts: lay(many(79)) }]);
    const avail = [...ids(80), "new", "new2"];
    const s80 = ok(addItem(at79, edit(at79, { id: "new", preset: "s" }, avail)));
    expect(stored(s80, "main", "desktop").length).toBe(80);
    expect(addItem(s80, edit(s80, { id: "new2", preset: "s" }, avail))).toEqual({ ok: false, error: "layout_full" });
  });

  test("G10 hidden items count toward the 80", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay(many(80)) }]);
    const avail = [...ids(79), "new"]; // w79 is unavailable
    expect(addItem(s, edit(s, { id: "new", preset: "s" }, avail))).toEqual({ ok: false, error: "layout_full" });
  });

  test("G10 loading keeps an over-limit layout and refuses another item", () => {
    const items = many(81, "loaded");
    const s = st([{ id: "main", name: "Main", layouts: lay(items) }]);
    expect(stored(s, "main", "desktop")).toHaveLength(81);
    expect(addItem(s, edit(s, { id: "extra", preset: "s" }, [...ids(81, "loaded"), "extra"])))
      .toEqual({ ok: false, error: "layout_full" });
  });

  test("G11 repeated widget ids in a loaded layout: the first is kept", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 2), I("a", 8, 0, 4, 2)]) }]);
    expect(stored(s, "main", "desktop")).toEqual([I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 2)]);
    expect(s.loadRecovery).toContainEqual({ path: "$.boards[0].layouts.desktop[2]", reason: "duplicate_widget_id", value: I("a", 8, 0, 4, 2) });
  });

  test("loading reports every malformed record or value it cannot keep in active state", () => {
    const raw = {
      version: "v2", active: "missing", boards: [null, { id: "", name: 9, layouts: { desktop: [null, { x: 0, y: 0, w: 1, h: 2 }], tablet: "bad" } }],
    };
    const s = loadState(raw);
    expect(s.version).toBe(0);
    expect(s.active).toBe("main");
    expect(s.loadRecovery).toEqual(expect.arrayContaining([
      { path: "$.version", reason: "invalid_version_normalized", value: "v2" },
      { path: "$.active", reason: "unknown_active_board_normalized", value: "missing" },
      { path: "$.boards[0]", reason: "invalid_board_record", value: null },
      { path: "$.boards[1].id", reason: "invalid_board_id_rekeyed", value: "" },
      { path: "$.boards[1].name", reason: "invalid_board_name_normalized", value: 9 },
      { path: "$.boards[1].layouts.tablet", reason: "invalid_layout_array", value: "bad" },
      { path: "$.boards[1].layouts.desktop[0]", reason: "invalid_widget_item", value: null },
      { path: "$.boards[1].layouts.desktop[1]", reason: "invalid_widget_item", value: { x: 0, y: 0, w: 1, h: 2 } },
    ]));
  });

  test("S05 unknown state, board, layout and item fields survive load and edits", () => {
    const raw = {
      futureState: { revision: 7 },
      boards: [{ id: "main", name: "Main", futureBoard: "board-meta", layouts: {
        ...lay([{ ...I("a", 0, 0, 4, 2), futureItem: { source: "later" } }]), futureLayout: ["layout-meta"],
      } }],
    };
    const loaded = loadState(raw);
    const renamed = ok(renameBoard(loaded, { baseVersion: loaded.version, id: "main", name: "Renamed" }));
    const moved = ok(moveItem(renamed, { ...edit(renamed, { id: "a", x: 4, y: 2 }, ["a"]) }));
    expect(moved.futureState).toEqual({ revision: 7 });
    expect(board(moved, "main").futureBoard).toBe("board-meta");
    expect(board(moved, "main").layouts.futureLayout).toEqual(["layout-meta"]);
    expect(stored(moved, "main", "desktop")[0].futureItem).toEqual({ source: "later" });
  });

  test("S05 item metadata survives add, move, resize, swap, remove, and reset for retained items", () => {
    const source = st([{ id: "main", name: "Main", layouts: lay([
      { ...I("a", 0, 0, 4, 2), itemMeta: "keep-a" },
      { ...I("b", 4, 0, 4, 2), itemMeta: "keep-b" },
    ]) }]);
    const added = ok(addItem(source, edit(source, { id: "c", preset: "s" })));
    expect(stored(added, "main", "desktop").find((i) => i.id === "a")?.itemMeta).toBe("keep-a");
    const moved = ok(moveItem(added, edit(added, { id: "a", x: 0, y: 3 })));
    expect(stored(moved, "main", "desktop").find((i) => i.id === "a")?.itemMeta).toBe("keep-a");
    const resized = ok(resizeItem(moved, edit(moved, { id: "a", w: 6, h: 3 })));
    expect(stored(resized, "main", "desktop").find((i) => i.id === "a")?.itemMeta).toBe("keep-a");
    const swapped = ok(swapItem(resized, edit(resized, { id: "a", direction: "next" })));
    expect(stored(swapped, "main", "desktop").find((i) => i.id === "a")?.itemMeta).toBe("keep-a");
    const removed = ok(removeItem(swapped, edit(swapped, { id: "c" })));
    expect(stored(removed, "main", "desktop").find((i) => i.id === "a")?.itemMeta).toBe("keep-a");
    const reset = ok(resetLayout(removed, edit(removed, { base: [{ id: "b", preset: "s" }] })));
    expect(stored(reset, "main", "desktop").find((i) => i.id === "b")?.itemMeta).toBe("keep-b");
  });

  test("S05 moving conflicting unknown item fields records both values in recovery", () => {
    const s = st([
      { id: "main", name: "Main", layouts: lay([{ ...I("a", 0, 0, 4, 2), meta: "source" }]) },
      { id: "other", name: "Other", layouts: lay([{ ...I("a", 4, 0, 4, 2), meta: "destination" }]) },
    ]);
    const moved = ok(moveWidgetToBoard(s, {
      baseVersion: s.version, from: "main", to: "other", id: "a", preset: "s", available: ["a"],
    }));
    expect(stored(moved, "other", "desktop")[0]).toMatchObject({ id: "a", meta: "destination" });
    expect(moved.loadRecovery).toContainEqual({
      path: "$.boards[other].layouts.desktop.a.meta",
      reason: "conflicting_unknown_item_field_on_move",
      value: { source: "source", destination: "destination" },
    });
  });
});

describe("Unavailable widgets", () => {
  // h is unavailable in every test below; it sits under where the others will settle.
  const H = I("h", 0, 0, 4, 2);
  const AV = ["a", "b", "c", "x", "w"];
  const withHidden = () => deepFreeze(st([
    { id: "main", name: "Main", layouts: lay([H, I("a", 0, 2, 4, 2), I("b", 4, 2, 4, 2)], [H], [I("h", 0, 0, 2, 2)]) },
    { id: "o", name: "Other", layouts: lay() },
  ]));

  test("U1 the visible layout contains only available items, settled", () => {
    const s = withHidden();
    expect(visibleLayout(board(s, "main"), "desktop", AV)).toEqual([I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 2)]);
    const raw = st([{ id: "main", name: "Main", layouts: lay([I("a", 20, 5.4, 4, 2)]) }]).boards[0];
    expect(visibleLayout(raw, "desktop", ["a"])).toEqual([I("a", 8, 0, 4, 2)]);
    expect(visibleLayout(raw, "desktop", [])).toEqual([]);
  });

  test("U2 add, move, resize, remove, swap, move between boards and reset never change a stored unavailable item", () => {
    const s = withHidden();
    const results = [
      addItem(s, edit(s, { id: "c", preset: "l" }, AV)),
      moveItem(s, edit(s, { id: "a", x: 0, y: 0 }, AV)),
      resizeItem(s, edit(s, { id: "a", w: 12, h: 12 }, AV)),
      removeItem(s, edit(s, { id: "a" }, AV)),
      swapItem(s, edit(s, { id: "a", direction: "next" }, AV)),
      moveWidgetToBoard(s, { baseVersion: 0, from: "main", to: "o", id: "a", preset: "s", available: AV }),
      resetLayout(s, edit(s, { base: [{ id: "c", preset: "l" }, { id: "h", preset: "s" }] }, AV)),
    ];
    for (const r of results) {
      const n = ok(r);
      // The U6 mark is the only change allowed.
      for (const d of ["desktop", "tablet"] as Device[]) expect(stored(n, "main", d).filter((i) => i.id === "h").map(bare)).toEqual([H]);
      expect(stored(n, "main", "phone").map(bare)).toEqual([I("h", 0, 0, 2, 2)]);
    }
  });

  test("U2 deleting the whole board does remove its unavailable items", () => {
    const s = st([{ id: "o", name: "O", layouts: lay([H]) }]);
    expect(ok(deleteBoard(s, { baseVersion: 0, id: "o" })).boards.map((b) => b.id)).toEqual(["main"]);
  });

  test("U3 saving an edit stores the new visible items plus every unavailable item unchanged", () => {
    const s = withHidden();
    const n = ok(moveItem(s, edit(s, { id: "b", x: 0, y: 0 }, AV)));
    expect(stored(n, "main", "desktop")).toEqual([I("b", 0, 0, 4, 2), I("a", 0, 2, 4, 2), held(H)]);
    expect(visibleLayout(board(n, "main"), "desktop", AV)).toEqual([I("b", 0, 0, 4, 2), I("a", 0, 2, 4, 2)]);
  });

  test("U4 a returning item takes its stored cell if it overlaps nothing visible", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([I("b", 0, 0, 4, 2), held(I("h", 4, 6, 4, 2))]) }]);
    expect(visibleLayout(board(s, "main"), "desktop", ["b", "h"])).toEqual([I("b", 0, 0, 4, 2), I("h", 4, 6, 4, 2)]);
  });

  test("U4 a returning item that overlaps something visible goes to the first free cell (G5 scan)", () => {
    const s = withHidden();
    const after = ok(moveItem(s, edit(s, { id: "a", x: 0, y: 0 }, AV))); // a now sits on h's stored cell
    const all = [...AV, "h"];
    expect(visibleLayout(board(after, "main"), "desktop", all))
      .toEqual([I("a", 0, 0, 4, 2), I("b", 4, 0, 4, 2), I("h", 8, 0, 4, 2)]);
    // The next edit saves that cell.
    const saved = ok(addItem(after, edit(after, { id: "c", preset: "s" }, all)));
    expect(stored(saved, "main", "desktop")).toContainEqual(I("h", 8, 0, 4, 2));
  });

  test("U4 several returning items are placed in stored order", () => {
    const layout = (first: Item, second: Item) =>
      st([{ id: "main", name: "Main", layouts: lay([I("b", 0, 0, 4, 2), first, second]) }]).boards[0];
    const c = held(I("c", 4, 0, 4, 2));
    const d = held(I("d", 4, 0, 8, 2));
    expect(visibleLayout(layout(c, d), "desktop", ["b", "c", "d"]))
      .toEqual([I("b", 0, 0, 4, 2), I("c", 4, 0, 4, 2), I("d", 0, 2, 8, 2)]);
    expect(visibleLayout(layout(d, c), "desktop", ["b", "c", "d"]))
      .toEqual([I("b", 0, 0, 4, 2), I("d", 4, 0, 8, 2), I("c", 0, 2, 4, 2)]);
  });

  test("U5 an edit that targets an unavailable item is refused", () => {
    const s = withHidden();
    const refused = { ok: false, error: "unavailable" } as const;
    expect(moveItem(s, edit(s, { id: "h", x: 4, y: 4 }, AV))).toEqual(refused);
    expect(resizeItem(s, edit(s, { id: "h", w: 6, h: 6 }, AV))).toEqual(refused);
    expect(removeItem(s, edit(s, { id: "h" }, AV))).toEqual(refused);
    expect(swapItem(s, edit(s, { id: "h", direction: "next" }, AV))).toEqual(refused);
    expect(addItem(s, edit(s, { id: "h", preset: "s" }, AV))).toEqual(refused);
    expect(moveWidgetToBoard(s, { baseVersion: 0, from: "main", to: "o", id: "h", preset: "s", available: AV })).toEqual(refused);
  });
});

describe("U6 held mark", () => {
  const one = (desktop: Item[], tablet: Item[] = []) =>
    deepFreeze(st([{ id: "main", name: "Main", layouts: lay(desktop, tablet) }]));
  const e = <Extra extends object>(s: State, extra: Extra, available: string[]) =>
    ({ baseVersion: s.version, board: "main", device: "desktop" as Device, available, ...extra });

  test("U6 a caller passing only the available set gets U4 behaviour after edits made while the widget was unavailable", () => {
    const s = one([I("a", 0, 0, 4, 2), I("h", 4, 0, 4, 2)]);
    // h is off; a is moved onto h's stored cell.
    const off = ok(moveItem(s, e(s, { id: "a", x: 4, y: 0 }, ["a"])));
    expect(stored(off, "main", "desktop")).toEqual([I("a", 4, 0, 4, 2), held(I("h", 4, 0, 4, 2))]);
    // h is back: it overlaps a, so it takes the first free cell (U4), with no extra input.
    expect(visibleLayout(board(off, "main"), "desktop", ["a", "h"])).toEqual([I("a", 4, 0, 4, 2), I("h", 0, 0, 4, 2)]);
    // The next edit stores that cell and drops the mark.
    const back = ok(addItem(off, e(off, { id: "c", preset: "s" }, ["a", "h", "c"])));
    const h = stored(back, "main", "desktop").find((i) => i.id === "h")!;
    expect(h).toEqual(I("h", 0, 0, 4, 2));
    expect("held" in h).toBe(false);
  });

  test("U6 every successful edit marks the unavailable items it stores, including moves between boards and reset", () => {
    const s = deepFreeze(st([
      { id: "main", name: "Main", layouts: lay([I("a", 0, 0, 4, 2), I("h", 4, 0, 4, 2)]) },
      { id: "o", name: "O", layouts: lay([I("g", 0, 0, 4, 2)]) },
    ]));
    const mv = ok(moveWidgetToBoard(s, { baseVersion: 0, from: "main", to: "o", id: "a", preset: "s", available: ["a"] }));
    expect(stored(mv, "main", "desktop")).toEqual([held(I("h", 4, 0, 4, 2))]);
    expect(stored(mv, "o", "desktop")).toEqual([I("a", 0, 0, 4, 2), held(I("g", 0, 0, 4, 2))]);
    const rs = ok(resetLayout(s, e(s, { base: [{ id: "a", preset: "s" }] }, ["a"])));
    expect(stored(rs, "main", "desktop")).toEqual([I("a", 0, 0, 4, 2), held(I("h", 4, 0, 4, 2))]);
  });

  test("U6 refused edits and edits that change nothing set no mark", () => {
    const s = one([I("a", 0, 0, 4, 2), I("h", 4, 0, 4, 2)]);
    expect(moveItem(s, { ...e(s, { id: "a", x: 0, y: 0 }, ["a"]), baseVersion: 9 })).toEqual({ ok: false, error: "conflict" });
    expect(removeItem(s, e(s, { id: "h" }, ["a"]))).toEqual({ ok: false, error: "unavailable" });
    expect(swapItem(s, e(s, { id: "a", direction: "prev" }, ["a"]))).toEqual({ ok: true, state: s });
    expect(stored(s, "main", "desktop")).toEqual([I("a", 0, 0, 4, 2), I("h", 4, 0, 4, 2)]);
  });

  test("U6 the first successful edit that stores it as visible removes the mark, only in the layout it stores", () => {
    const s = one([I("a", 0, 0, 4, 2), held(I("h", 4, 0, 4, 2))], [held(I("h", 0, 0, 4, 2))]);
    const n = ok(moveItem(s, e(s, { id: "a", x: 0, y: 3 }, ["a", "h"])));
    expect(stored(n, "main", "desktop").some((i) => i.held)).toBe(false);
    expect(stored(n, "main", "tablet")).toEqual([held(I("h", 0, 0, 4, 2))]);
  });

  test("U6 a held item stays held through more edits while still unavailable", () => {
    const s = one([I("a", 0, 0, 4, 2), held(I("h", 4, 0, 4, 2))]);
    const n = ok(resizeItem(s, e(s, { id: "a", w: 6, h: 3 }, ["a"])));
    expect(stored(n, "main", "desktop")).toContainEqual(held(I("h", 4, 0, 4, 2)));
  });

  test("U6 loading keeps the mark", () => {
    const s = st([{ id: "main", name: "Main", layouts: lay([
      { ...I("h", 4, 0, 4, 2), held: true }, { ...I("x", 0, 2, 4, 2), held: false } as any, { ...I("y", 0, 4, 4, 2), held: "yes" } as any,
    ]) }]);
    expect(stored(s, "main", "desktop")).toEqual([held(I("h", 4, 0, 4, 2)), I("x", 0, 2, 4, 2), I("y", 0, 4, 4, 2)]);
    expect(stored(s, "main", "desktop").map((i) => "held" in i)).toEqual([true, false, false]);
  });

  test("U6 reading a layout never changes state", () => {
    const s = one([I("a", 0, 0, 4, 2), held(I("h", 0, 0, 4, 2))]);
    const before = JSON.stringify(s);
    const view = visibleLayout(board(s, "main"), "desktop", ["a", "h"]);
    expect(view).toEqual([I("a", 0, 0, 4, 2), I("h", 4, 0, 4, 2)]);
    expect(view.some((i) => "held" in i)).toBe(false);
    expect(JSON.stringify(s)).toBe(before);
  });

  test("U6 an item unavailable and available again with no edit in between has no mark and needs none", () => {
    const plain = one([I("h", 4, 5, 4, 2)]);
    expect(visibleLayout(board(plain, "main"), "desktop", [])).toEqual([]);
    expect(visibleLayout(board(plain, "main"), "desktop", ["h"])).toEqual([I("h", 4, 0, 4, 2)]); // settled like any item
    expect(stored(plain, "main", "desktop")).toEqual([I("h", 4, 5, 4, 2)]);
    const marked = one([held(I("h", 4, 5, 4, 2))]);
    expect(visibleLayout(board(marked, "main"), "desktop", ["h"])).toEqual([I("h", 4, 5, 4, 2)]); // U4: keeps its cell
  });

  test("U6 the returning parameter is removed from the public functions", () => {
    expect(visibleLayout.length).toBe(3);
    expect(visibleItems.length).toBe(3);
  });
});

describe("Moving a widget between boards", () => {
  const two = (dest = lay()) => deepFreeze(st([
    { id: "main", name: "Main", layouts: lay([I("w", 0, 0, 4, 2), I("z", 0, 2, 4, 2)], [I("w", 0, 0, 4, 2)], [I("w", 0, 0, 2, 2)]) },
    { id: "o", name: "Other", layouts: dest },
  ]));
  const mv = (s: State, preset: "s" | "m" | "l" = "l") =>
    moveWidgetToBoard(s, { baseVersion: s.version, from: "main", to: "o", id: "w", preset, available: ["w", "z", "x"] });

  test("M1 it applies to all three device classes in one change", () => {
    const n = ok(mv(two()));
    expect(n.version).toBe(1);
    for (const d of ["desktop", "tablet", "phone"] as Device[]) {
      expect(stored(n, "main", d).some((i) => i.id === "w")).toBe(false);
      expect(stored(n, "o", d).some((i) => i.id === "w")).toBe(true);
    }
  });

  test("M2 it is removed from the source and added to the destination by G5 with the given preset", () => {
    const n = ok(mv(two(lay([I("x", 0, 0, 4, 2)], [], [I("x", 0, 0, 1, 2)]))));
    expect(stored(n, "main", "desktop")).toEqual([I("z", 0, 0, 4, 2)]);
    expect(stored(n, "o", "desktop")).toEqual([I("x", 0, 0, 4, 2), I("w", 4, 0, 8, 4)]);
    expect(stored(n, "o", "tablet")).toEqual([I("w", 0, 0, 8, 4)]);
    expect(stored(n, "o", "phone")).toEqual([I("x", 0, 0, 1, 2), I("w", 0, 2, 2, 4)]);
    expect(stored(ok(mv(two(), "s")), "o", "phone")).toEqual([I("w", 0, 0, 1, 2)]);
  });

  test("M3 where the destination already has it, that copy keeps position and size", () => {
    const n = ok(mv(two(lay([], [I("w", 2, 3, 6, 5)], []))));
    expect(stored(n, "o", "tablet")).toEqual([I("w", 2, 3, 6, 5)]);
    expect(stored(n, "o", "desktop")).toEqual([I("w", 0, 0, 8, 4)]);
    expect(stored(n, "main", "tablet")).toEqual([]);
  });

  test("U6 and S05 moving into an available held copy clears held and preserves item metadata", () => {
    const s = deepFreeze(st([
      { id: "main", name: "Main", layouts: lay([{ ...I("w", 0, 0, 4, 2), sourceMeta: "from-source" }]) },
      { id: "o", name: "Other", layouts: lay([{ ...held(I("w", 4, 6, 4, 2)), destinationMeta: "from-destination" }, { ...I("h", 0, 0, 4, 2), hiddenMeta: "held-sibling" }]) },
    ]));
    const n = ok(moveWidgetToBoard(s, { baseVersion: 0, from: "main", to: "o", id: "w", preset: "s", available: ["w"] }));
    expect(stored(n, "o", "desktop")).toEqual([
      { ...I("w", 4, 6, 4, 2), sourceMeta: "from-source", destinationMeta: "from-destination" },
      { ...held(I("h", 0, 0, 4, 2)), hiddenMeta: "held-sibling" },
    ]);
    expect(stored(n, "main", "desktop")).toEqual([]);
  });

  test("M4 if any destination layout would exceed 80 items the whole move is refused", () => {
    const full = many(80, "p").map((i) => ({ ...i, x: 0, w: 1, y: i.y })); // phone: 80 items
    const s = two(lay([], [], full));
    const before = JSON.stringify(s);
    expect(mv(s)).toEqual({ ok: false, error: "layout_full" });
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe("Reset", () => {
  const s = () => deepFreeze(st([
    { id: "main", name: "Main", layouts: lay([I("old", 0, 0, 4, 2), I("h", 4, 0, 4, 2)], [I("old", 0, 0, 4, 2)]) },
    { id: "o", name: "Other", layouts: lay([I("old", 0, 0, 4, 2)]) },
  ]));
  const base = [{ id: "a", preset: "s" as const }, { id: "b", preset: "l" as const }, { id: "c", preset: "m" as const }];
  const AV = ["old", "a", "b", "c"];

  test("R1 reset replaces the visible items of main on one device with the base widgets by G5", () => {
    const n = ok(resetLayout(s(), edit(s(), { base }, AV)));
    expect(stored(n, "main", "desktop")).toEqual([I("a", 0, 0, 4, 2), I("b", 4, 0, 8, 4), I("c", 0, 2, 4, 3), held(I("h", 4, 0, 4, 2))]);
    expect(stored(n, "main", "tablet")).toEqual([I("old", 0, 0, 4, 2)]);
    const phone = ok(resetLayout(s(), { ...edit(s(), { base }, AV), device: "phone" }));
    expect(stored(phone, "main", "phone")).toEqual([I("a", 0, 0, 1, 2), I("b", 0, 2, 2, 4), I("c", 0, 6, 2, 2)]);
  });

  test("R1 reset only works on main", () => {
    expect(resetLayout(s(), { ...edit(s(), { base }, AV), board: "o" })).toEqual({ ok: false, error: "not_main" });
  });

  test("R1 unavailable items stay through a reset", () => {
    const n = ok(resetLayout(s(), edit(s(), { base: [{ id: "h", preset: "l" }, ...base] }, AV)));
    expect(stored(n, "main", "desktop").filter((i) => i.id === "h")).toEqual([held(I("h", 4, 0, 4, 2))]);
  });
});

describe("CAESAR default boards", () => {
  test("C2 the fresh state holds the whole set at version 0 with Main active and first", () => {
    const s = caesarState();
    expect(s.version).toBe(0);
    expect(s.active).toBe("main");
    expect(s.boards.map((b) => b.id)).toEqual(CAESAR_BOARDS.map((b) => b.id));
    expect(s.boards).toHaveLength(9);
    expect(loadState(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  test("C2 every board is laid out on all devices without overlap, wide grids in columns and phone stacked", () => {
    for (const b of caesarState().boards) {
      const def = CAESAR_BOARDS.find((x) => x.id === b.id)!;
      for (const d of ["desktop", "tablet", "phone"] as Device[]) {
        expect(b.layouts[d].map((i) => i.id)).toEqual([...def.widgets]);
        expect(settle(b.layouts[d])).toEqual(b.layouts[d]);
        for (const i of b.layouts[d]) expect(i.x + i.w).toBeLessThanOrEqual(columns(d));
      }
    }
    const team = caesarState().boards.find((b) => b.id === "caesar-board-team-ops")!;
    expect(team.layouts.desktop.map((i) => [i.x, i.y])).toEqual([[0, 0], [4, 0], [8, 0]]);
    expect(team.layouts.tablet.map((i) => [i.x, i.y])).toEqual([[0, 0], [4, 0], [0, 3]]);
    expect(team.layouts.phone.map((i) => [i.x, i.y, i.w])).toEqual([[0, 0, 2], [0, 4, 2], [0, 8, 2]]);
  });

  test("C1 adding to an existing state keeps every board and widget the user has", () => {
    const mine = st([{ id: "main", name: "Main", layouts: lay([I("sample-agenda", 0, 0, 4, 2)]) }, { id: "u", name: "Mine", layouts: lay([I("x", 0, 0, 1, 2)]) }], 5, "u");
    const n = ok(addCaesarBoards(mine, { baseVersion: 5 }));
    expect(n.version).toBe(6);
    expect(n.active).toBe("u");
    expect(n.boards.slice(0, 2)).toEqual(mine.boards);
    expect(n.boards).toHaveLength(2 + CAESAR_BOARDS.length - 1);
  });

  test("C1 fills an empty Main, skips boards already present, and is a no-op when complete", () => {
    const empty = st([{ id: "main", name: "Main", layouts: lay() }, { id: "caesar-board-dev", name: "My Dev", layouts: lay([I("x", 0, 0, 1, 2)]) }], 0);
    const n = ok(addCaesarBoards(empty, { baseVersion: 0 }));
    expect(stored(n, "main", "desktop").map((i) => i.id)).toEqual(["caesar-engines", "caesar-notes", "caesar-knowledge"]);
    expect(board(n, "caesar-board-dev").name).toBe("My Dev");
    expect(n.boards.filter((b) => b.id === "caesar-board-dev")).toHaveLength(1);
    expect(ok(addCaesarBoards(n, { baseVersion: 1 }))).toBe(n);
    expect(ok(addCaesarBoards(caesarState(), { baseVersion: 0 })).version).toBe(0);
  });

  test("C1 respects the board cap and the base version", () => {
    const blank = (id: string) => ({ id, name: id, layouts: lay() });
    const room = st(["main", ...ids(17, "u")].map(blank));
    expect(ok(addCaesarBoards(room, { baseVersion: 0 })).boards).toHaveLength(MAX_BOARDS);
    const full = st([{ id: "main", name: "Main", layouts: lay([I("x", 0, 0, 1, 2)]) }, ...ids(19, "u").map(blank)]);
    expect(addCaesarBoards(full, { baseVersion: 0 })).toEqual({ ok: false, error: "too_many_boards" });
    expect(addCaesarBoards(full, { baseVersion: 9 })).toEqual({ ok: false, error: "conflict" });
  });
});
