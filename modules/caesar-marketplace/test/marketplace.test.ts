import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ALLOWED_GRANTS, ModuleHost, SubprocessModuleSandboxRunner, sha256Hex, validateManifest } from "../../../core/modules/src/index.ts";
import { compareVersions, handle, inspect, installedList, installPlan, parseIndex, RIGHTS, search, smoke } from "../src/index.ts";

const dir = resolve(import.meta.dir, "..");
const bytes = (s: string) => sha256Hex(s);
const PKG = {
  notes: { id: "notes-sync", kind: "plugin", name: "Notes Sync", version: "1.2.0", summary: { en: "Sync notes to a folder.", pl: "Synchronizuje notatki z folderem." }, rights: ["ui:panel", "storage:scoped"], sha256: bytes("notes-1.2.0"), tags: ["notes"] },
  web: { id: "web-search", kind: "skill", name: "Web Search", version: "2.0.0", summary: { en: "Search the web from chat.", pl: "Szukaj w sieci z czatu." }, rights: ["chat:command", "network:egress"], sha256: bytes("web-2.0.0") },
  board: { id: "board", kind: "module", name: "Board", version: "0.3.0-beta.1", summary: { en: "Kanban for notes.", pl: "Tablica kanban." }, rights: ["ui:panel"], sha256: bytes("board") },
};
const INDEX = [PKG.notes, PKG.web, PKG.board];

describe("manifest and rights", () => {
  test("manifest is valid and its checksum matches index.ts (re-run sha256sum src/index.ts after editing it)", async () => {
    const m = validateManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
    expect(m.id).toBe("caesar-marketplace");
    expect(m.grants).toEqual(["ui:panel"]); // no network: the host fetches
    expect(m.sha256).toBe(sha256Hex(await readFile(join(dir, "src/index.ts"))));
  });
  test("rights match the module host's grants exactly", () => {
    expect(Object.keys(RIGHTS).sort()).toEqual([...ALLOWED_GRANTS].sort());
    for (const r of Object.values(RIGHTS)) expect(r.text.pl).not.toBe(r.text.en);
  });
});

describe("A-110/A-253 catalog", () => {
  test("malformed or duplicate catalog entries are dropped and counted", () => {
    const { packages, rejected } = parseIndex([...INDEX, { ...PKG.notes }, { id: "X Bad" }, null, { ...PKG.web, id: "w2", sha256: "nothex" }, { ...PKG.web, id: "w3", version: "1" }]);
    expect(packages.map(p => p.id)).toEqual(["notes-sync", "web-search", "board"]);
    expect(rejected).toBe(5);
    expect(parseIndex("nope")).toEqual({ packages: [], rejected: 0 });
  });

  test("search ranks name matches first, filters by kind, flags installed and updates", () => {
    expect(search({ index: INDEX, query: "notes" }).results.map(r => r.id)).toEqual(["notes-sync", "board"]);
    expect(search({ index: INDEX, kind: "skill" }).results.map(r => r.id)).toEqual(["web-search"]);
    expect(search({ index: INDEX, query: "zzz" }).results).toEqual([]);
    const r = search({ index: INDEX, installed: [{ id: "notes-sync", version: "1.1.9" }], lang: "pl" }).results.find(x => x.id === "notes-sync")!;
    expect(r).toMatchObject({ installedVersion: "1.1.9", updateWaiting: true, risk: "low", summary: "Synchronizuje notatki z folderem." });
    expect(search({ index: INDEX }).results.find(x => x.id === "web-search")!.risk).toBe("high");
  });

  test("inspect explains each declared right; installed lists rights, updates and packages gone from the catalog", () => {
    const i = inspect({ index: INDEX, id: "web-search" });
    expect(i.ok && i.package.rights).toEqual([
      { right: "chat:command", risk: "medium", text: "Adds commands you can use in chat." },
      { right: "network:egress", risk: "high", text: "Can connect to the internet." },
    ]);
    expect(inspect({ index: INDEX, id: "nope" })).toEqual({ ok: false, error: "not_found" });
    const list = installedList({ index: INDEX, installed: [{ id: "board", version: "0.3.0-beta.1" }, { id: "gone", version: "1.0.0" }] });
    expect(list.map(x => [x.id, x.inCatalog, x.updateWaiting])).toEqual([["board", true, false], ["gone", false, false]]);
  });

  test("versions compare like semver, prereleases before releases", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });
});

describe("A-110 nothing installs without approval; tampered packages are refused", () => {
  test("no approval: a card, never an install", () => {
    const p = installPlan({ index: INDEX, id: "web-search", artifactSha256: PKG.web.sha256 });
    expect(p.status).toBe("needs_approval");
    if (p.status !== "needs_approval") return;
    expect(p.card).toMatchObject({ action: "install", risk: "high", question: "Install Web Search 2.0.0?", sha256: PKG.web.sha256 });
    expect(p.card.cardId).toMatch(/^[0-9a-f]{64}$/);
    for (const decision of [undefined, "maybe", true]) {
      expect(installPlan({ index: INDEX, id: "web-search", artifactSha256: PKG.web.sha256, approval: { cardId: p.card.cardId, decision } }).status).toBe("needs_approval");
    }
  });

  test("approve installs exactly the approved card; deny does not install", () => {
    const ask = installPlan({ index: INDEX, id: "notes-sync", artifactSha256: PKG.notes.sha256, installed: [{ id: "notes-sync", version: "1.0.0" }] });
    if (ask.status !== "needs_approval") throw new Error("expected a card");
    expect(ask.card.action).toBe("update");
    const ok = installPlan({ index: INDEX, id: "notes-sync", artifactSha256: PKG.notes.sha256.toUpperCase(), approval: { cardId: ask.card.cardId, decision: "approve" } });
    expect(ok).toEqual({ status: "approved", cardId: ask.card.cardId, install: { id: "notes-sync", kind: "plugin", version: "1.2.0", sha256: PKG.notes.sha256, rights: ["storage:scoped", "ui:panel"] } });
    expect(installPlan({ index: INDEX, id: "notes-sync", artifactSha256: PKG.notes.sha256, approval: { cardId: ask.card.cardId, decision: "deny" } }).status).toBe("denied");
  });

  test("a tampered package is refused, even with a valid approval", () => {
    const ask = installPlan({ index: INDEX, id: "notes-sync", artifactSha256: PKG.notes.sha256 });
    if (ask.status !== "needs_approval") throw new Error("expected a card");
    const bad = installPlan({ index: INDEX, id: "notes-sync", artifactSha256: bytes("notes-1.2.0 + malware"), approval: { cardId: ask.card.cardId, decision: "approve" } });
    expect(bad).toMatchObject({ status: "refused", reason: "tampered" });
    expect(installPlan({ index: INDEX, id: "notes-sync", artifactSha256: "", lang: "pl" })).toMatchObject({ status: "refused", reason: "tampered", message: "Pobrany pakiet nie zgadza się z katalogiem. Nie został zainstalowany." });
  });

  test("an approval for an older card is stale when the version, hash or rights change", () => {
    const ask = installPlan({ index: INDEX, id: "notes-sync", artifactSha256: PKG.notes.sha256 });
    if (ask.status !== "needs_approval") throw new Error("expected a card");
    const approval = { cardId: ask.card.cardId, decision: "approve" };
    const moreRights = { ...PKG.notes, rights: [...PKG.notes.rights, "network:egress"] };
    expect(installPlan({ index: [moreRights], id: "notes-sync", artifactSha256: PKG.notes.sha256, approval })).toMatchObject({ status: "refused", reason: "approval_stale" });
    const newer = { ...PKG.notes, version: "1.3.0", sha256: bytes("n13") };
    expect(installPlan({ index: [newer], id: "notes-sync", artifactSha256: newer.sha256, approval })).toMatchObject({ status: "refused", reason: "approval_stale" });
  });

  test("unknown or prototype-named rights block the install; bad requests are refused", () => {
    for (const right of ["fs:root", "toString", "__proto__"]) {
      const pkg = { ...PKG.board, rights: ["ui:panel", right] };
      expect(installPlan({ index: [pkg], id: "board", artifactSha256: pkg.sha256 })).toMatchObject({ status: "refused", reason: "unknown_right" });
    }
    expect(installPlan({ index: INDEX, id: "nope", artifactSha256: PKG.web.sha256 })).toMatchObject({ reason: "not_found" });
    expect(installPlan({ index: INDEX, id: 5 })).toMatchObject({ reason: "invalid_request" });
    expect(smoke()).toBe(true);
    expect(handle("nope", {})).toEqual({ ok: false, error: "unknown_action", action: "nope" });
  });
});

describe("in the real sandbox", () => {
  let tmp = "", host: ModuleHost;
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "caesar-market-"));
    host = new ModuleHost({ stateFile: join(tmp, "modules.json"), runner: new SubprocessModuleSandboxRunner({ timeoutMs: 10_000 }) });
  });
  afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });

  test("installs, runs search and the approval flow, and an edited index.ts is refused", async () => {
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect((await host.install(manifest, dir)).ok).toBe(true);
    const call = async (action: string, payload: unknown) => { const r = await host.invoke("caesar-marketplace", action, payload, "ui:panel"); expect(r.ok).toBe(true); return (r as { result: any }).result; };
    expect((await call("search", { index: INDEX, query: "web" })).results[0].id).toBe("web-search");
    const ask = await call("install_plan", { index: INDEX, id: "web-search", artifactSha256: PKG.web.sha256 });
    expect(ask.status).toBe("needs_approval");
    expect((await call("install_plan", { index: INDEX, id: "web-search", artifactSha256: PKG.web.sha256, approval: { cardId: ask.card.cardId, decision: "approve" } })).status).toBe("approved");
    expect((await call("install_plan", { index: INDEX, id: "web-search", artifactSha256: bytes("evil") })).reason).toBe("tampered");
    // The module's own checksum guards it the same way: a manifest with a wrong hash will not install.
    const other = new ModuleHost({ stateFile: join(tmp, "other.json") });
    expect(await other.install({ ...manifest, sha256: "0".repeat(64) }, dir)).toMatchObject({ ok: false, code: "checksum_mismatch" });
  }, 60_000);
});
