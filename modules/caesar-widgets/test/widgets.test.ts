import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ModuleHost, SubprocessModuleSandboxRunner, sha256Hex, validateManifest } from "../../../core/modules/src/index.ts";
import { catalog, configure, handle, render, smoke } from "../src/index.ts";

const dir = resolve(import.meta.dir, "..");
const NOW = "2026-12-07T12:34:56Z";
const DOCTOR = { status: "degraded" as const, checks: [{ label: "Runtime", status: "ok" as const }, { label: "Secret storage", status: "degraded" as const }] };

describe("manifest", () => {
  test("is valid and its checksum matches index.ts (re-run sha256sum src/index.ts after editing it)", async () => {
    const m = validateManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
    expect(m.id).toBe("caesar-widgets");
    expect(m.grants).toEqual(["ui:panel"]);
    expect(m.sha256).toBe(sha256Hex(await readFile(join(dir, "src/index.ts"))));
  });
});

describe("A-202 widgets: real data or unknown", () => {
  test("every widget without its data source says unknown, never a guess", () => {
    for (const kind of ["clock", "system", "agents"]) {
      const v = render({ kind, id: "w1" }, {});
      expect(v.state).toBe("unknown");
      expect(v.lines[0]!.value).toBe("unknown");
      expect(render({ kind, id: "w1" }, {}, "pl").lines[0]!.value).toBe("nieznane");
    }
    expect(render({ kind: "clock", id: "w1" }, { now: "not a date" }).state).toBe("unknown");
  });

  test("with data: clock uses its time zone; system shows problems, focus shows all checks", () => {
    expect(render({ kind: "clock", id: "c", settings: { timeZone: "Europe/Warsaw" } }, { now: NOW }).lines).toEqual([{ label: "Europe/Warsaw", value: "13:34" }]);
    expect(render({ kind: "clock", id: "c", settings: { seconds: true } }, { now: NOW }).lines[0]!.value).toBe("12:34:56");
    const focus = render({ kind: "clock", id: "c" }, { now: NOW }, "en", true);
    expect(focus).toMatchObject({ focus: true, state: "ok" });
    expect(focus.lines[1]!.value).toContain("2026");
    const small = render({ kind: "system", id: "s" }, { doctor: DOCTOR });
    expect(small.lines.map(l => [l.label, l.value, l.tone])).toEqual([["Overall", "warning", "warn"], ["Secret storage", "warning", "warn"]]);
    expect(render({ kind: "system", id: "s" }, { doctor: DOCTOR }, "pl", true).lines.map(l => l.value)).toEqual(["ostrzeżenie", "ok", "ostrzeżenie"]);
  });

  test("agents and note: short in the tile, complete in focus", () => {
    const agents = Array.from({ length: 6 }, (_, i) => ({ label: `A${i}`, state: i === 0 ? "proven" : "signed_out" }));
    const tile = render({ kind: "agents", id: "a" }, { agents });
    expect(tile.lines.length).toBe(4);
    expect(tile.note).toBe("And 2 more.");
    expect(render({ kind: "agents", id: "a" }, { agents }, "en", true).lines.length).toBe(6);
    expect(render({ kind: "agents", id: "a", settings: { provenOnly: true } }, { agents }).lines.map(l => l.label)).toEqual(["A0"]);
    const text = "one\ntwo\nthree\nfour";
    expect(render({ kind: "note", id: "n", settings: { text } }).lines[0]!.value).toBe("one\ntwo\nthree");
    expect(render({ kind: "note", id: "n", settings: { text } }, {}, "en", true).lines[0]!.value).toBe(text);
    expect(render({ kind: "note", id: "n" }).note).toContain("Empty note");
  });
});

describe("per-widget settings", () => {
  test("defaults filled, unknown fields dropped, bad values refused with the field named", () => {
    expect(configure("clock", { timeZone: "Asia/Tokyo", junk: 1 })).toEqual({ ok: true, settings: { timeZone: "Asia/Tokyo", seconds: false } });
    expect(configure("clock", { timeZone: "Mars/Olympus" })).toEqual({ ok: false, errors: [{ field: "timeZone", message: "Unknown time zone." }] });
    expect(configure("clock", { seconds: "yes" }, "pl")).toMatchObject({ ok: false, errors: [{ field: "seconds", message: "Musi być tak albo nie." }] });
    expect(configure("note", { text: "x".repeat(2001) })).toMatchObject({ ok: false, errors: [{ field: "text" }] });
    expect(configure("nope", {})).toMatchObject({ ok: false, errors: [{ field: "kind" }] });
    expect(configure("note", [1])).toMatchObject({ ok: false, errors: [{ field: "settings" }] });
  });

  test("a saved settings blob that is bad renders as an error card, never throws", () => {
    expect(render({ kind: "clock", id: "c", settings: { timeZone: 5 } }, { now: NOW })).toMatchObject({ state: "error" });
    expect(render({ kind: "clock", id: "BAD ID" }, {})).toMatchObject({ state: "error", note: "Invalid widget id." });
    expect(render(null, null)).toMatchObject({ state: "error" });
    expect(render({ kind: "__proto__", id: "x" }, {})).toMatchObject({ state: "error" });
  });

  test("catalog lists every kind with its settings, in both languages", () => {
    expect(catalog().map(k => k.kind)).toEqual(["clock", "note", "system", "agents"]);
    expect(catalog("pl").find(k => k.kind === "clock")!.settings.map(s => s.label)).toEqual(["Strefa czasowa", "Pokaż sekundy"]);
    expect(smoke()).toBe(true);
    expect(handle("nope", {})).toEqual({ ok: false, error: "unknown_action", action: "nope" });
  });
});

describe("in the real sandbox", () => {
  let tmp = "", host: ModuleHost;
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "caesar-widgets-"));
    host = new ModuleHost({ stateFile: join(tmp, "modules.json"), runner: new SubprocessModuleSandboxRunner({ timeoutMs: 10_000 }) });
  });
  afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });

  test("installs (smoke passes), serves every action, and an unknown action does not disable it", async () => {
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    const res = await host.install(manifest, dir);
    expect(res.ok).toBe(true);
    const call = async (action: string, payload: unknown) => { const r = await host.invoke("caesar-widgets", action, payload, "ui:panel"); expect(r.ok).toBe(true); return (r as { result: any }).result; };
    expect((await call("contract", {})).module).toBe("caesar-widgets");
    expect((await call("catalog", { lang: "pl" }))[0].title).toBe("Zegar");
    expect(await call("render", { widget: { kind: "clock", id: "c", settings: { timeZone: "Europe/Warsaw" } }, sources: { now: NOW } })).toMatchObject({ state: "ok", lines: [{ value: "13:34" }] });
    expect(await call("configure", { kind: "clock", settings: { timeZone: "x/y" } })).toMatchObject({ ok: false });
    expect(await call("nope", {})).toMatchObject({ error: "unknown_action" });
    expect((await host.load()).find(r => r.manifest.id === "caesar-widgets")!.status).toBe("enabled");
  }, 60_000);
});
