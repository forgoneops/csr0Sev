import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ModuleHost,
  ResourceOwnerManager,
  ScopeViolationError,
  ScopedProfileStore,
  sha256Hex,
  type ModuleManifest,
} from "../src/index.ts";

let tempDir = "";

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

async function writeTestModule(
  baseDir: string,
  subDir: string,
  source: string,
  overrides: Partial<ModuleManifest> = {},
): Promise<{ dir: string; manifest: ModuleManifest }> {
  const dir = join(baseDir, subDir);
  await mkdir(dir, { recursive: true });
  const entry = overrides.entry ?? "index.ts";
  await writeFile(join(dir, entry), source, "utf8");
  const manifest: ModuleManifest = {
    id: overrides.id ?? "weather-widget",
    name: overrides.name ?? "Weather Widget",
    version: overrides.version ?? "1.0.0",
    required: overrides.required ?? false,
    entry,
    grants: overrides.grants ?? ["ui:panel"],
    sha256: overrides.sha256 ?? sha256Hex(source),
  };
  return { dir, manifest };
}

describe("core/modules (A-084, A-085, A-086)", () => {
  test("A-084 installs, switches on/off, enforces grants, and isolates a crashing module without crashing host", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-modules-"));
    const host = new ModuleHost({ stateFile: join(tempDir, "modules-state.json") });

    const goodMod = await writeTestModule(
      tempDir,
      "good-v1",
      `
export function smoke() { return true; }
export function handle(action, payload) {
  if (action === "crash") { throw new Error("boom from module"); }
  return { echoed: payload, action };
}
`,
    );

    // Rejects tampered checksum
    const badHash = await host.install({ ...goodMod.manifest, sha256: "0".repeat(64) }, goodMod.dir);
    expect(badHash.ok).toBe(false);
    if (!badHash.ok) expect(badHash.code).toBe("checksum_mismatch");

    // Rejects unknown grant
    const badGrant = await host.install({ ...goodMod.manifest, grants: ["root:all"] as never }, goodMod.dir);
    expect(badGrant.ok).toBe(false);
    if (!badGrant.ok) expect(badGrant.code).toBe("unknown_grant");

    // Live install with real subprocess smoke test
    const installed = await host.install(goodMod.manifest, goodMod.dir);
    expect(installed.ok).toBe(true);
    if (!installed.ok) return;
    expect(installed.module.status).toBe("enabled");
    expect(installed.module.lastSmoke.ok).toBe(true);

    // Invoke with allowed grant succeeds
    const okRes = await host.invoke("weather-widget", "ping", { v: 1 }, "ui:panel");
    expect(okRes).toEqual({ ok: true, result: { echoed: { v: 1 }, action: "ping" } });

    // Invoke requiring undeclared grant is refused
    const deniedGrant = await host.invoke("weather-widget", "ping", null, "network:egress");
    expect(deniedGrant.ok).toBe(false);
    if (!deniedGrant.ok) expect(deniedGrant.code).toBe("grant_denied");

    // Switch off and back on without restart
    const disabled = await host.setEnabled("weather-widget", false);
    expect(disabled.ok && disabled.module.status === "disabled").toBe(true);
    const blockedWhileOff = await host.invoke("weather-widget", "ping");
    expect(blockedWhileOff.ok).toBe(false);
    const reenabled = await host.setEnabled("weather-widget", true);
    expect(reenabled.ok && reenabled.module.status === "enabled").toBe(true);

    // K-1 / A-084: crashing module leaves host alive and is automatically switched off
    const crashed = await host.invoke("weather-widget", "crash");
    expect(crashed.ok).toBe(false);
    if (!crashed.ok) {
      expect(crashed.code).toBe("module_crashed");
      expect(crashed.disabledAfterCrash).toBe(true);
    }
    expect(host.get("weather-widget")?.status).toBe("crashed");
  });

  test("A-084 module update runs smoke test and automatically rolls back a broken version", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-modules-upd-"));
    const host = new ModuleHost({ stateFile: join(tempDir, "modules-state.json") });

    const v1 = await writeTestModule(
      tempDir,
      "v1",
      `export function smoke() { return true; }\nexport function handle() { return "v1-ok"; }`,
      { id: "notes-mod", version: "1.0.0", required: true },
    );
    expect((await host.install(v1.manifest, v1.dir)).ok).toBe(true);

    // Required module cannot be disabled or removed
    expect((await host.setEnabled("notes-mod", false)).ok).toBe(false);
    expect((await host.remove("notes-mod")).ok).toBe(false);

    // Broken v2 fails smoke test -> rolls back to v1
    const v2Broken = await writeTestModule(
      tempDir,
      "v2-broken",
      `export function smoke() { throw new Error("broken release"); }`,
      { id: "notes-mod", version: "2.0.0", required: true },
    );
    const failedUpd = await host.update(v2Broken.manifest, v2Broken.dir);
    expect(failedUpd.ok).toBe(false);
    if (!failedUpd.ok) {
      expect(failedUpd.rolledBack).toBe(true);
      expect(failedUpd.code).toBe("update_rolled_back");
    }
    expect(host.get("notes-mod")?.manifest.version).toBe("1.0.0");
    expect(await host.invoke("notes-mod", "run")).toEqual({ ok: true, result: "v1-ok" });

    // Working v2 passes smoke test -> active
    const v2Good = await writeTestModule(
      tempDir,
      "v2-good",
      `export function smoke() { return true; }\nexport function handle() { return "v2-ok"; }`,
      { id: "notes-mod", version: "2.0.1", required: true },
    );
    const okUpd = await host.update(v2Good.manifest, v2Good.dir);
    expect(okUpd.ok).toBe(true);
    expect(host.get("notes-mod")?.manifest.version).toBe("2.0.1");
    expect(await host.invoke("notes-mod", "run")).toEqual({ ok: true, result: "v2-ok" });
  });

  test("A-085 one backend per host and recycled PID is never adopted", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-owner-"));
    const liveProcs = new Map<number, number>([[4242, 10001]]);
    const mgr = new ResourceOwnerManager({
      lockFile: join(tempDir, "owners.json"),
      inspectProcess: async (pid) => {
        const st = liveProcs.get(pid);
        return st !== undefined ? { alive: true, startTime: st } : { alive: false, startTime: null };
      },
    });

    const first = await mgr.acquireBackend("127.0.0.1", { pid: 4242, startTime: 10001 });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Second backend on the same host is refused while first is alive
    const second = await mgr.acquireBackend("127.0.0.1", { pid: 9999, startTime: 20002 });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe("already_owned");

    // Simulate OS recycling PID 4242 with a different startTime (99999)
    liveProcs.set(4242, 99999);
    const recycledCheck = await mgr.verifyOwnership("backend", "127.0.0.1", { pid: 4242, startTime: 10001 }, first.record.token);
    expect(recycledCheck).toEqual({ ok: false, reason: "pid_recycled" });

    // A new legitimate backend can now acquire without adopting the recycled PID
    liveProcs.set(5555, 30003);
    const replacement = await mgr.acquireBackend("127.0.0.1", { pid: 5555, startTime: 30003 });
    expect(replacement.ok).toBe(true);
    if (replacement.ok) {
      expect(replacement.record.owner).toEqual({ pid: 5555, startTime: 30003 });
    }
  });

  test("A-086 profiles and connections never leak state and every stored key declares its scope", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-profiles-"));
    const store = new ScopedProfileStore({ filePath: join(tempDir, "profiles.json"), initialProfileId: "personal" });

    // Unscoped write is refused
    await expect(store.setScoped("profile", "", "theme", "ember")).rejects.toBeInstanceOf(ScopeViolationError);

    await store.setScoped("profile", "personal", "theme", "ember");
    await store.setScoped("connection", "conn-personal", "endpoint", "https://personal.local");
    await store.setScoped("profile", "work", "theme", "slate");

    expect(await store.getActiveProfileValue("theme")).toBe("ember");
    expect((await store.listActiveProfileEntries()).map((e) => e.scopeId)).toEqual(["personal"]);

    // Switch profile: zero state from personal is visible
    await store.switchProfile("work");
    expect(await store.getActiveProfileValue("theme")).toBe("slate");
    expect((await store.listActiveProfileEntries()).every((e) => e.scopeId === "work")).toBe(true);
    expect(await store.listScoped("connection", "conn-work")).toEqual([]);
  });
});
