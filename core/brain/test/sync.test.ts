import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainVault, BrainSync, WriteQueue, syncAdditive } from "../src/index.ts";

const dirs: string[] = [];
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), "brain-sync-")); dirs.push(dir); return dir; };
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe("B-040 additive sync", () => {
  test("a note on one side is copied to the other, both ways", async () => {
    const [a, b] = [await temp(), await temp()];
    await mkdir(join(a, "notes"), { recursive: true });
    await mkdir(join(b, "notes"), { recursive: true });
    await writeFile(join(a, "notes/from-a.md"), "# A\n");
    await writeFile(join(b, "notes/from-b.md"), "# B\n");
    const report = await syncAdditive({ root: a, device: "a" }, { root: b, device: "b" });
    expect(report.conflicts).toHaveLength(0);
    expect(await readFile(join(b, "notes/from-a.md"), "utf8")).toBe("# A\n");
    expect(await readFile(join(a, "notes/from-b.md"), "utf8")).toBe("# B\n");
  });

  test("two devices editing one note offline keep both versions and delete nothing", async () => {
    const [a, b] = [await temp(), await temp()];
    await mkdir(join(a, "notes"), { recursive: true });
    await mkdir(join(b, "notes"), { recursive: true });
    await writeFile(join(a, "notes/shared.md"), "# Shared\n\ndevice A\n");
    await writeFile(join(b, "notes/shared.md"), "# Shared\n\ndevice B\n");
    const report = await syncAdditive({ root: a, device: "a" }, { root: b, device: "b" });
    expect(report.conflicts).toHaveLength(1);
    const aFiles = await readdir(join(a, "notes"));
    const bFiles = await readdir(join(b, "notes"));
    expect(aFiles).toHaveLength(3);
    expect(bFiles).toHaveLength(3);
    expect(await readFile(join(a, "notes/shared.md"), "utf8")).toContain("device A");
    expect(await readFile(join(b, "notes/shared.md"), "utf8")).toContain("device B");
    const aCopies = await Promise.all(aFiles.filter(f => f.includes("conflict")).map(f => readFile(join(a, "notes", f), "utf8")));
    const bCopies = await Promise.all(bFiles.filter(f => f.includes("conflict")).map(f => readFile(join(b, "notes", f), "utf8")));
    expect(aCopies).toContain("# Shared\n\ndevice A\n");
    expect(aCopies).toContain("# Shared\n\ndevice B\n");
    expect(bCopies).toContain("# Shared\n\ndevice A\n");
    expect(bCopies).toContain("# Shared\n\ndevice B\n");
    // Both variants are present on both roots after one pass; a second pass is idempotent.
    const again = await syncAdditive({ root: a, device: "a" }, { root: b, device: "b" });
    expect(await readdir(join(a, "notes"))).toHaveLength(3);
    expect(await readdir(join(b, "notes"))).toHaveLength(3);
    expect(again.conflicts).toHaveLength(0);
  });

  test("a note with a key-like string is blocked and names the file", async () => {
    const [a, b] = [await temp(), await temp()];
    await mkdir(join(a, "notes"), { recursive: true });
    await writeFile(join(a, "notes/secret.md"), "token sk-abcdefghijklmnopqrstuvwx\n");
    const report = await syncAdditive({ root: a, device: "a" }, { root: b, device: "b" });
    expect(report.ok).toBe(false);
    expect(report.blocked[0]!.path).toBe("notes/secret.md");
    expect(await readdir(join(b, "notes")).catch(() => [])).toHaveLength(0);
  });
});

describe("B-039 offline queue", () => {
  test("a queued write flushes once and the same hash is not applied twice", async () => {
    const root = await temp();
    const vault = new BrainVault({ root });
    await vault.init();
    const queue = new WriteQueue(vault);
    await queue.queue("notes/offline.md", "# Offline\n\nwritten while away\n");
    expect((await queue.status()).pending).toBe(1);
    expect((await queue.flush())).toEqual({ applied: 1, duplicates: 0 });
    await queue.queue("notes/offline.md", "# Offline\n\nwritten while away\n");
    expect((await queue.flush())).toEqual({ applied: 0, duplicates: 1 });
    expect((await queue.status()).pending).toBe(0);
    expect((await vault.read("notes/offline.md"))!.content).toContain("written while away");
  });
});

describe("B-038 source of truth is a role", () => {
  test("two devices switch roles and sync through the configured peer", async () => {
    const [a, b] = [await temp(), await temp()];
    const vaultA = new BrainVault({ root: a });
    await vaultA.init();
    const vaultB = new BrainVault({ root: b });
    await vaultB.init();
    const syncA = new BrainSync(vaultA);
    const syncB = new BrainSync(vaultB);
    expect((await syncA.settings()).role).toBe("source");
    await syncA.setSettings({ role: "source", device: "laptop", peerRoot: b });
    await syncB.setSettings({ role: "peer", device: "vps", peerRoot: a });
    await vaultA.write("notes/from-laptop.md", "# Laptop\n");
    const result = await syncA.run();
    expect(result.reason).toBeUndefined();
    expect(await vaultB.read("notes/from-laptop.md")).not.toBeNull();
    await vaultB.write("notes/from-vps.md", "# VPS\n");
    await syncB.run();
    expect(await vaultA.read("notes/from-vps.md")).not.toBeNull();
    const switched = await syncB.setSettings({ role: "source" });
    expect(switched.role).toBe("source");
  });
});
