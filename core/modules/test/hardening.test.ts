import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ModuleHost, ScopeViolationError, ScopedProfileStore, SubprocessModuleSandboxRunner, sha256Hex, type ModuleManifest,
} from "../src/index.ts";

let dir = "";
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "caesar-modules-hard-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function mod(sub: string, source: string, over: Partial<ModuleManifest> = {}) {
  const d = join(dir, sub);
  await mkdir(d, { recursive: true });
  await writeFile(join(d, "index.ts"), source);
  const manifest: ModuleManifest = { id: "mod-a", name: "M", version: "1.0.0", entry: "index.ts", grants: ["ui:panel"], sha256: sha256Hex(source), ...over };
  return { dir: d, manifest };
}
const SMOKE_OK = "export function smoke() { return true; }\n";

describe("A-084 sandbox isolation", () => {
  test("a module never sees the host environment", async () => {
    process.env.CAESAR_TEST_API_KEY = "sk-host-secret";
    try {
      const host = new ModuleHost();
      const m = await mod("env", SMOKE_OK + "export function handle() { return { key: process.env.CAESAR_TEST_API_KEY ?? null, n: Object.keys(process.env).length }; }");
      expect((await host.install(m.manifest, m.dir)).ok).toBe(true);
      const res = await host.invoke("mod-a", "read");
      expect(res.ok && (res.result as { key: unknown }).key).toBeNull();
    } finally { delete process.env.CAESAR_TEST_API_KEY; }
  });

  test("a module cannot fake a passing smoke test by printing a result and exiting", async () => {
    const host = new ModuleHost();
    const m = await mod("spoof", `export function smoke() { process.stdout.write("\\n" + JSON.stringify({ ok: true }) + "\\n", () => process.exit(0)); return new Promise(() => {}); }`);
    const res = await host.install(m.manifest, m.dir);
    expect(res).toMatchObject({ ok: false, code: "smoke_test_failed" });
  });

  test("a module without a smoke test is refused", async () => {
    const m = await mod("nosmoke", "export function handle() { return 1; }");
    expect(await new ModuleHost().install(m.manifest, m.dir)).toMatchObject({ ok: false, code: "smoke_test_failed" });
  });

  test("a hanging module and a module that exits are switched off; the host keeps serving others", async () => {
    const host = new ModuleHost({ runner: new SubprocessModuleSandboxRunner({ timeoutMs: 1500 }) });
    const hang = await mod("hang", SMOKE_OK + "export async function handle() { await new Promise(() => setInterval(() => {}, 1000)); }", { id: "hang" });
    const exit = await mod("exit", SMOKE_OK + "export function handle() { process.exit(3); }", { id: "exit" });
    const fine = await mod("fine", SMOKE_OK + "export function handle(a, p) { return p; }", { id: "fine" });
    for (const m of [hang, exit, fine]) expect((await host.install(m.manifest, m.dir)).ok).toBe(true);
    expect(await host.invoke("hang", "x")).toMatchObject({ ok: false, code: "module_crashed", disabledAfterCrash: true });
    expect(await host.invoke("exit", "x")).toMatchObject({ ok: false, code: "module_crashed" });
    expect(host.get("hang")?.status).toBe("crashed");
    expect(host.get("exit")?.status).toBe("crashed");
    expect(await host.invoke("fine", "echo", { big: "x".repeat(200_000) })).toEqual({ ok: true, result: { big: "x".repeat(200_000) } });
  }, 20_000);

  test("a file changed after install is caught on invoke and the module is switched off", async () => {
    const host = new ModuleHost();
    const m = await mod("tamper", SMOKE_OK + "export function handle() { return 1; }");
    await host.install(m.manifest, m.dir);
    await writeFile(join(m.dir, "index.ts"), SMOKE_OK + "export function handle() { return 'evil'; }");
    expect(await host.invoke("mod-a", "x")).toMatchObject({ ok: false, code: "checksum_mismatch" });
    expect(await host.setEnabled("mod-a", true)).toMatchObject({ ok: false, code: "checksum_mismatch" });
  });
});

describe("A-084 switchable modules and rollback", () => {
  test("rollback returns to the previous version and back again; without one it says so", async () => {
    const host = new ModuleHost({ stateFile: join(dir, "state.json") });
    const v1 = await mod("v1", SMOKE_OK + "export function handle() { return 'v1'; }");
    const v2 = await mod("v2", SMOKE_OK + "export function handle() { return 'v2'; }", { version: "2.0.0" });
    await host.install(v1.manifest, v1.dir);
    expect(await host.rollback("mod-a")).toMatchObject({ ok: false, code: "no_previous_version" });
    expect((await host.update(v2.manifest, v2.dir)).ok).toBe(true);
    const back = await host.rollback("mod-a");
    expect(back.ok && back.module.manifest.version).toBe("1.0.0");
    expect(back.ok && back.module.lastError).toContain("Rolled back from 2.0.0 to 1.0.0");
    expect(await host.invoke("mod-a", "x")).toEqual({ ok: true, result: "v1" });
    // State survives a restart.
    const again = new ModuleHost({ stateFile: join(dir, "state.json") });
    expect((await again.load()).map(r => r.manifest.version)).toEqual(["1.0.0"]);
    expect((await again.rollback("mod-a")).ok).toBe(true);
    expect(await again.invoke("mod-a", "x")).toEqual({ ok: true, result: "v2" });
  });

  test("a corrupt state file is set aside and reported; invalid records are skipped", async () => {
    const state = join(dir, "state.json");
    await writeFile(state, "{ not json");
    const host = new ModuleHost({ stateFile: state });
    expect(await host.load()).toEqual([]);
    expect(host.recovery()[0]).toContain("moved to");
    expect((await readdir(dir)).some(f => f.startsWith("state.json.corrupt-"))).toBe(true);
    await writeFile(state, JSON.stringify({ version: 1, modules: [{ manifest: { id: "x" }, moduleDir: dir }] }));
    const second = new ModuleHost({ stateFile: state });
    expect(await second.load()).toEqual([]);
    expect(second.recovery()[0]).toContain("invalid module record");
  });

  test("two installs of the same module at once: one wins, the other is refused", async () => {
    const host = new ModuleHost({ stateFile: join(dir, "state.json") });
    const m = await mod("dup", SMOKE_OK);
    const results = await Promise.all([host.install(m.manifest, m.dir), host.install(m.manifest, m.dir)]);
    expect(results.map(r => r.ok).sort()).toEqual([false, true]);
    expect(results.find(r => !r.ok)).toMatchObject({ code: "already_installed" });
    expect(JSON.parse(await readFile(join(dir, "state.json"), "utf8")).modules).toHaveLength(1);
  });
});

describe("A-085 one backend per host across processes", () => {
  test("processes racing for the backend: exactly one wins", async () => {
    const lockFile = join(dir, "owners.json");
    const src = resolve(import.meta.dir, "../src/index.ts");
    const script = `
      import { ResourceOwnerManager, defaultProcessInspector } from ${JSON.stringify(src)};
      const me = await defaultProcessInspector(process.pid);
      const mgr = new ResourceOwnerManager({ lockFile: ${JSON.stringify(lockFile)} });
      const res = await mgr.acquireBackend("127.0.0.1", { pid: process.pid, startTime: me.startTime });
      console.log(JSON.stringify({ ok: res.ok }));
      await Bun.sleep(1500); // stay alive so the others see a live owner
    `;
    const procs = Array.from({ length: 5 }, () => Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" }));
    const outs = await Promise.all(procs.map(async p => { const t = await new Response(p.stdout).text(); await p.exited; return JSON.parse(t.trim()) as { ok: boolean }; }));
    expect(outs.filter(o => o.ok)).toHaveLength(1);
    expect(await readdir(dir)).not.toContain("owners.json.lock");
  }, 20_000);
});

describe("A-086 profile isolation", () => {
  test("another profile's keys cannot be read while it is not active; connection keys stay inside their profile", async () => {
    const file = join(dir, "profiles.json");
    const store = new ScopedProfileStore({ filePath: file, initialProfileId: "personal" });
    await store.setScoped("connection", "openai", "endpoint", "personal-endpoint");
    await store.setScoped("module", "notes", "layout", "grid");
    await store.setScoped("profile", "work", "theme", "slate"); // the owner may prepare another profile
    await expect(store.getScoped("profile", "work", "theme")).rejects.toMatchObject({ code: "inactive_profile" });
    await expect(store.listScoped("profile", "work")).rejects.toBeInstanceOf(ScopeViolationError);
    await store.switchProfile("work");
    expect(await store.getScoped("connection", "openai", "endpoint")).toBeNull();
    expect(await store.listScoped("module", "notes")).toEqual([]);
    expect(await store.getActiveProfileValue("theme")).toBe("slate");
    await store.setScoped("connection", "openai", "endpoint", "work-endpoint");
    const reloaded = new ScopedProfileStore({ filePath: file });
    expect(reloaded.getActiveProfileId()).toBe("default");
    await reloaded.load();
    expect(reloaded.getActiveProfileId()).toBe("work");
    expect((await reloaded.getScoped("connection", "openai", "endpoint"))?.value).toBe("work-endpoint");
    await reloaded.switchProfile("personal");
    expect((await reloaded.getScoped("connection", "openai", "endpoint"))?.value).toBe("personal-endpoint");
  });

  test("a stored entry without an owning profile is refused at load", async () => {
    const file = join(dir, "profiles.json");
    await writeFile(file, JSON.stringify({ version: 1, activeProfileId: "p", entries: [{ scope: "connection", scopeId: "c", key: "k", value: 1, updatedAt: "" }] }));
    await expect(new ScopedProfileStore({ filePath: file }).load()).rejects.toMatchObject({ code: "scope_required" });
  });
});
