import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAESAR_WIDGET_IDS, hydrateCaesarWidgets, loadCaesarWidget, refreshCaesarWidget, renderCaesarWidget, type WidgetView } from "../src/caesar-widgets.ts";
import { createShellServer, sampleRegistry } from "../src/index.ts";

const ids = ["engines", "notes", "knowledge", "approvals", "running", "conversations", "crew", "machine"].map(x => "caesar-" + x);
const stub = (routes: Record<string, unknown>) => async (url: string) =>
  url in routes ? Response.json(routes[url]) : new Response("{}", { status: 500 });
const summary = (over: object = {}) => ({ summary: { waitingCount: 0, work: { running: [] }, crew: [], ...over } });

// One API payload per widget: an empty answer and one with data.
const cases: Record<string, { routes: [Record<string, unknown>, Record<string, unknown>]; shown: string }> = {
  "caesar-engines": { shown: "Codex", routes: [{ "/api/connectors": { connectors: [] } }, { "/api/connectors": { connectors: [
    { label: "Codex", enabled: true, health: { transportState: "ready" } }, { label: "Claude", enabled: true, health: { transportState: "signed_out" } }] } }] },
  "caesar-notes": { shown: "Older note", routes: [{ "/api/brain/notes": { notes: [] } }, { "/api/brain/notes": { notes: [
    { title: "Older note", mtime: "2026-01-01T00:00:00Z" }, { title: "<b>Newest</b>", mtime: "2026-12-01T00:00:00Z" }] } }] },
  "caesar-knowledge": { shown: "Pending proposals", routes: [{ "/api/brain/status": { status: { notes: 0, proposals: 0, activeGrants: 0 } } }, { "/api/brain/status": { status: { notes: 12, proposals: 2, activeGrants: 1 } } }] },
  "caesar-approvals": { shown: "Send mail", routes: [{ "/api/approvals?status=pending": { approvals: [] } }, { "/api/approvals?status=pending": { approvals: [{ actionSummary: "Send mail", toolName: "mail" }] }, "/api/egress/policy": { hosts: [{ enabled: true }, { enabled: false }] } }] },
  "caesar-running": { shown: "Ship it", routes: [{ "/api/operations/summary": summary() }, { "/api/operations/summary": summary({ waitingCount: 3, work: { running: [{ title: "Ship it", owner: "codex" }] } }) }] },
  "caesar-conversations": { shown: "Plan the week", routes: [{ "/api/chat/sessions": { sessions: [] } }, { "/api/chat/sessions": { sessions: [{ title: "Plan the week", updatedAt: "2026-12-01T00:00:00Z" }] } }] },
  "caesar-crew": { shown: "Caesar", routes: [{ "/api/operations/summary": summary() }, { "/api/operations/summary": summary({ crew: [{ name: "Caesar", status: "working" }, { name: "Scribe", status: "idle" }] }) }] },
  "caesar-machine": { shown: "Data folder", routes: [{ "/api/setup/doctor": { report: { status: "ok", checks: [] } } }, { "/api/setup/doctor": { report: { status: "degraded", checks: [{ label: "Runtime", status: "ok" }, { label: "Data folder", status: "degraded" }] } } }] },
};

describe("CAESAR widgets", () => {
  test("every widget id is registered, handled and has a test case", () => {
    expect([...CAESAR_WIDGET_IDS].sort()).toEqual([...ids].sort());
    expect(Object.keys(cases).sort()).toEqual([...ids].sort());
    for (const id of ids) expect(sampleRegistry.find(x => x.id === id)).toMatchObject({ kind: "widget", title: { en: expect.any(String), pl: expect.any(String) } });
  });

  for (const id of ids) {
    test(`${id}: empty state, data state and an open action`, async () => {
      const [emptyRoutes, dataRoutes] = cases[id]!.routes;
      const empty = await loadCaesarWidget(id, stub(emptyRoutes));
      expect(empty.empty).toBe(true);
      const emptyHtml = renderCaesarWidget(id, { kind: "ready", view: empty }, "en");
      expect(emptyHtml).toContain("cw-empty");
      expect(emptyHtml).toContain("data-cw-open");
      const data = await loadCaesarWidget(id, stub(dataRoutes));
      expect(data.empty).toBe(false);
      const html = renderCaesarWidget(id, { kind: "ready", view: data }, "en");
      expect(html).toContain(cases[id]!.shown);
      expect(html).not.toContain("cw-empty");
      expect(html).toContain("data-cw-open");
    });

    test(`${id}: loading and error states, in both languages`, () => {
      expect(renderCaesarWidget(id, { kind: "loading" }, "en")).toContain("Loading…");
      expect(renderCaesarWidget(id, { kind: "loading" }, "pl")).toContain("Wczytywanie…");
      expect(renderCaesarWidget(id, { kind: "error" }, "en")).toContain("data-cw-retry");
      expect(renderCaesarWidget(id, { kind: "error" }, "pl")).toContain("Ponów");
      const view: WidgetView = { n: 0, rows: [], facts: [], empty: true };
      expect(renderCaesarWidget(id, { kind: "ready", view }, "pl")).not.toBe(renderCaesarWidget(id, { kind: "ready", view }, "en"));
    });

    test(`${id}: a failing API rejects so the tile can show its error state`, async () => {
      await expect(loadCaesarWidget(id, async () => new Response("{}", { status: 500 }))).rejects.toThrow();
    });
  }

  test("summaries are real numbers from the API, escaped and limited to the top five", async () => {
    const engines = await loadCaesarWidget("caesar-engines", stub(cases["caesar-engines"]!.routes[1]));
    expect(engines).toMatchObject({ n: 1, of: 2 });
    const notes = Array.from({ length: 8 }, (_, i) => ({ title: i === 7 ? "<b>Newest</b>" : "n" + i, mtime: `2026-12-0${i + 1}T00:00:00Z` }));
    const view = await loadCaesarWidget("caesar-notes", stub({ "/api/brain/notes": { notes } }));
    expect(view.n).toBe(8);
    expect(view.rows).toHaveLength(5);
    expect(view.rows[0]!.label).toBe("<b>Newest</b>");
    const html = renderCaesarWidget("caesar-notes", { kind: "ready", view }, "en");
    expect(html).toContain("&lt;b&gt;Newest&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });

  test("approvals still list when the egress policy cannot be read", async () => {
    const view = await loadCaesarWidget("caesar-approvals", stub({ "/api/approvals?status=pending": { approvals: [{ actionSummary: "Do it", toolName: "t" }] } }));
    expect(view).toMatchObject({ n: 1, facts: [] });
  });

  test("refreshCaesarWidget bypasses TTL, drops stale delayed in-flight loads, preserves locale and other caches", async () => {
    const makeTile = (id: string) => ({
      dataset: { cw: id },
      innerHTML: "",
      querySelector: () => null,
    });
    const enginesTile = makeTile("caesar-engines");
    const notesTile = makeTile("caesar-notes");
    const root = {
      querySelectorAll(sel: string) {
        if (sel === "[data-cw]") return [enginesTile, notesTile];
        if (sel === '[data-cw="caesar-engines"]') return [enginesTile];
        if (sel === '[data-cw="caesar-notes"]') return [notesTile];
        return [];
      },
    } as unknown as ParentNode;

    let notesCalls = 0;
    let resolveDelayedStale!: (res: Response) => void;
    let enginesCalls = 0;
    const delayedFetch = (url: string): Promise<Response> => {
      if (url === "/api/brain/notes") {
        notesCalls += 1;
        return Promise.resolve(Response.json({ notes: [{ title: "Keep cached", mtime: "2026-12-01T00:00:00Z" }] }));
      }
      if (url === "/api/connectors") {
        enginesCalls += 1;
        if (enginesCalls === 1) {
          // Initial load (delayed): will resolve LATE with stale 0/4 installed_only
          return new Promise<Response>(resolve => { resolveDelayedStale = resolve; });
        }
        // Forced refresh after setup proof: resolves IMMEDIATELY with 1/4 ready
        return Promise.resolve(Response.json({
          connectors: [
            { label: "Codex", enabled: true, health: { transportState: "ready" } },
            { label: "Claude", enabled: true, health: { transportState: "installed_only" } },
            { label: "Hermes", enabled: true, health: { transportState: "not_installed" } },
            { label: "Agy", enabled: true, health: { transportState: "not_installed" } },
          ],
        }));
      }
      return Promise.resolve(new Response("{}", { status: 500 }));
    };

    // 1. Initial hydrate starts delayed Engines fetch and caches Notes.
    hydrateCaesarWidgets(root, "pl", delayedFetch);
    await new Promise(r => setTimeout(r, 10));
    expect(enginesCalls).toBe(1);
    expect(notesCalls).toBe(1);
    expect(notesTile.innerHTML).toContain("Keep cached");

    // 2. Setup proof completes while request #1 is STILL in flight: force-refresh Engines only.
    refreshCaesarWidget("caesar-engines", root, "pl", delayedFetch);
    await new Promise(r => setTimeout(r, 10));
    expect(enginesCalls).toBe(2);
    expect(notesCalls).toBe(1); // Other widget cache untouched
    expect(enginesTile.innerHTML).toContain("<strong>1</strong><span> / 4</span> <span>silników gotowych</span>");
    expect(enginesTile.innerHTML).toContain("<small>gotowy</small>");

    // 3. Delayed stale request #1 finally resolves with 0/4: MUST NOT overwrite newer 1/4 result!
    resolveDelayedStale(Response.json({
      connectors: [
        { label: "Codex", enabled: true, health: { transportState: "installed_only" } },
        { label: "Claude", enabled: true, health: { transportState: "installed_only" } },
        { label: "Hermes", enabled: true, health: { transportState: "not_installed" } },
        { label: "Agy", enabled: true, health: { transportState: "not_installed" } },
      ],
    }));
    await new Promise(r => setTimeout(r, 10));
    expect(enginesTile.innerHTML).toContain("<strong>1</strong><span> / 4</span> <span>silników gotowych</span>");
    expect(enginesTile.innerHTML).toContain("<small>gotowy</small>");

    // 4. Subsequent hydrate inside TTL keeps cached 1/4 Engines and cached Notes with zero extra fetches.
    hydrateCaesarWidgets(root, "pl", delayedFetch);
    await new Promise(r => setTimeout(r, 10));
    expect(enginesCalls).toBe(2);
    expect(notesCalls).toBe(1);
    expect(enginesTile.innerHTML).toContain("<strong>1</strong><span> / 4</span> <span>silników gotowych</span>");
  });
});

describe("CAESAR default workspaces on the server", () => {
  let server: Awaited<ReturnType<typeof createShellServer>> | undefined;
  let dir = "";
  afterEach(async () => { await server?.close(); server = undefined; if (dir) await rm(dir, { recursive: true, force: true }); dir = ""; });
  const start = async (seed?: unknown) => {
    dir = await mkdtemp(join(tmpdir(), "caesar-widgets-"));
    if (seed) await writeFile(join(dir, "state.json"), JSON.stringify(seed));
    server = await createShellServer({ stateFile: join(dir, "state.json"), host: "127.0.0.1", port: 0 });
    return `http://127.0.0.1:${server.port}`;
  };
  const state = async (base: string) => (await (await fetch(base + "/api/workspaces/state")).json() as any).state;
  const change = (base: string, baseVersion: number, change: object) => fetch(base + "/api/workspaces/change", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseVersion, change }) });

  test("a fresh install starts with the CAESAR set, every widget available and laid out on all devices", async () => {
    const base = await start();
    const s = await state(base);
    expect(s.version).toBe(0);
    expect(s.boards.map((b: any) => b.name)).toEqual(["Main", "Daily", "Content Studio", "Web Studio", "Home", "Dev", "Knowledge", "Team Ops", "System"]);
    const main = s.boards[0];
    for (const d of ["desktop", "tablet", "phone"]) expect(main.layouts[d].map((i: any) => i.id)).toEqual(["caesar-engines", "caesar-notes", "caesar-knowledge"]);
    expect(main.layouts.desktop.map((i: any) => i.x)).toEqual([0, 4, 8]);
    expect(main.layouts.phone.map((i: any) => i.y)).toEqual([0, 4, 8]);
    expect(s.boards[2].layouts.desktop).toEqual([]);
    const avail = new Set(sampleRegistry.map(x => x.id));
    for (const b of s.boards) for (const d of ["desktop", "tablet", "phone"]) for (const i of b.layouts[d]) expect(avail.has(i.id)).toBe(true);
  });

  test("an existing install is never overwritten; the missing boards are offered through addCaesarBoards", async () => {
    const mine = { id: "main", name: "Main", layouts: { desktop: [{ id: "sample-agenda", x: 0, y: 0, w: 4, h: 2 }], tablet: [], phone: [] } };
    const base = await start({ version: 7, active: "main", boards: [mine, { id: "b1", name: "Mine", layouts: { desktop: [], tablet: [], phone: [] } }] });
    const before = await state(base);
    expect(before.boards).toHaveLength(2);
    const stale = await change(base, 6, { type: "addCaesarBoards" });
    expect(stale.status).toBe(409);
    const r = await change(base, 7, { type: "addCaesarBoards" });
    expect(r.status).toBe(200);
    const after = (await r.json() as any).state;
    expect(after.version).toBe(8);
    expect(after.active).toBe("main");
    expect(after.boards[0]).toEqual(before.boards[0]);
    expect(after.boards[1]).toEqual(before.boards[1]);
    expect(after.boards.map((b: any) => b.name).slice(2)).toEqual(["Daily", "Content Studio", "Web Studio", "Home", "Dev", "Knowledge", "Team Ops", "System"]);
    const again = await change(base, 8, { type: "addCaesarBoards" });
    expect((await again.json() as any).state.version).toBe(8);
  });

  test("an empty Main is filled, and the 20-board cap holds", async () => {
    const blank = (id: string) => ({ id, name: id, layouts: { desktop: [], tablet: [], phone: [] } });
    const base = await start({ version: 3, active: "main", boards: ["main", ...Array.from({ length: 15 }, (_, i) => "u" + i)].map(blank) });
    const r = await change(base, 3, { type: "addCaesarBoards" });
    const s = (await r.json() as any).state;
    expect(s.boards).toHaveLength(20);
    expect(s.boards[0].layouts.desktop).toHaveLength(3);
    expect(s.boards.slice(16).map((b: any) => b.name)).toEqual(["Daily", "Content Studio", "Web Studio", "Home"]);
    const full = await change(base, 4, { type: "addCaesarBoards" });
    expect(full.status).toBe(422);
    expect((await full.json() as any).error).toBe("too_many_boards");
  });
});
