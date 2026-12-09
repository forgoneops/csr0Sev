import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackupError, BackupManager, UpdaterService, assertSafeArchivePath, compareVersions, generateReleaseKeypair,
  sha256, signRelease, verifySignedRelease, type ReleaseFileEntry, type ReleasePayload, type SignedRelease,
} from "../src/index.ts";

let dir = "";
let installDir = "", stateDir = "";
const keys = generateReleaseKeypair();
const trusted = { k1: keys.publicKeyPem };
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "caesar-updater-"));
  installDir = join(dir, "install"); stateDir = join(dir, "state");
  await mkdir(installDir, { recursive: true });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const file = (path: string, content: string, extra: Partial<ReleaseFileEntry> = {}): ReleaseFileEntry => ({ path, content, sha256: sha256(content), ...extra });
function release(version: string, files: ReleaseFileEntry[], over: Partial<ReleasePayload> = {}): SignedRelease {
  return signRelease({ version, buildId: `b-${version}`, channel: "stable", publishedAt: "2026-12-07T00:00:00Z", changelog: { en: "x", pl: "x" }, files, ...over }, keys.privateKeyPem, "k1");
}
function updater(over: Partial<ConstructorParameters<typeof UpdaterService>[0]> = {}) {
  return new UpdaterService({ installDir, stateDir, trustedPublicKeys: trusted, initialVersion: "1.0.0", moduleSmokeCheck: async () => ({ ok: true }), ...over });
}
/** Snapshot of the install dir: path -> base64 bytes and mode. */
async function snapshot(root: string, rel = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, await snapshot(root, r));
    else out[r] = `${(await readFile(join(root, r))).toString("base64")}:${((await stat(join(root, r))).mode & 0o777).toString(8)}`;
  }
  return out;
}

describe("A-081 signatures: no unsigned path, no bypass", () => {
  test("unsigned, untrusted, tampered, unsafe and malformed releases are refused even with bypass-looking env vars", () => {
    process.env.CAESAR_SKIP_SIGNATURE = "1"; process.env.CAESAR_UPDATER_INSECURE = "1";
    try {
      const good = release("1.1.0", [file("app/main.js", "v2")]);
      expect(verifySignedRelease(good, trusted)).toEqual({ ok: true });
      expect(verifySignedRelease({ ...good, signature: "" }, trusted)).toMatchObject({ code: "unsigned_release" });
      expect(verifySignedRelease({ ...good, keyId: "other" }, trusted)).toMatchObject({ code: "untrusted_key" });
      expect(verifySignedRelease({ ...good, keyId: "__proto__" }, trusted)).toMatchObject({ code: "untrusted_key" });
      expect(verifySignedRelease({ ...good, keyId: "toString" }, trusted)).toMatchObject({ code: "untrusted_key" });
      expect(verifySignedRelease({ ...good, payload: { ...good.payload, version: "9.9.9" } }, trusted)).toMatchObject({ code: "invalid_signature" });
      expect(verifySignedRelease(release("1.1.0", [file("../escape.js", "x")]), trusted)).toMatchObject({ code: "unsafe_release_path" });
      expect(verifySignedRelease(release("1.1.0", [file("a/./b.js", "x")]), trusted)).toMatchObject({ code: "unsafe_release_path" });
      expect(verifySignedRelease(release("1.1.0", [{ ...file("a.js", "x"), sha256: "0".repeat(64) }]), trusted)).toMatchObject({ code: "checksum_mismatch" });
      expect(verifySignedRelease(release("1.1.0", [{ path: "a.js" } as never]), trusted)).toMatchObject({ code: "invalid_release" });
      expect(verifySignedRelease(null, trusted)).toMatchObject({ code: "invalid_release" });
    } finally { delete process.env.CAESAR_SKIP_SIGNATURE; delete process.env.CAESAR_UPDATER_INSECURE; }
  });

  test("an unsigned release is refused by applyRelease, writes a receipt and changes nothing", async () => {
    await writeFile(join(installDir, "app.js"), "v1");
    const u = updater();
    const bad = { ...release("1.1.0", [file("app.js", "v2")]), signature: "" };
    const res = await u.applyRelease(bad);
    expect(res).toMatchObject({ ok: false, code: "unsigned_release", rolledBack: false });
    expect(await readFile(join(installDir, "app.js"), "utf8")).toBe("v1");
    expect((await u.listReceipts())[0]).toMatchObject({ outcome: "refused", gate: { signals: { signatureValid: false } } });
  });

  test("the module smoke check is required: no default that passes", () => {
    expect(() => new UpdaterService({ installDir, stateDir, trustedPublicKeys: trusted } as never)).toThrow("moduleSmokeCheck");
  });
});

describe("A-081 three-signal gate, backup, receipts, build stamp", () => {
  test("a good release applies: stamp moves, backup exists, receipt shows all three signals", async () => {
    await writeFile(join(installDir, "app.js"), "v1");
    const u = updater();
    await u.recordBaseline([{ path: "app.js", content: "v1", required: true }]);
    const res = await u.applyRelease(release("1.1.0", [file("app.js", "v2", { required: true })]));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.stamp).toMatchObject({ version: "1.1.0", buildId: "b-1.1.0", state: "ready" });
    expect(res.stamp.pid).toBeUndefined();
    expect(res.receipt.gate).toEqual({ ok: true, signals: { signatureValid: true, baselineSelfCheck: true, moduleSmokeTests: true }, details: [] });
    expect(await readFile(join(installDir, "app.js"), "utf8")).toBe("v2");
    const preview = await u.backups.previewBackup(u.backups.archivePathFor(res.receipt.backupId!));
    expect(preview.entries.map(e => e.path)).toEqual(["app.js"]);
    expect(await readdir(stateDir)).not.toContain("update.lock");
  });

  test("a failing module smoke test rolls back byte for byte, keeps modes, and the receipt says why", async () => {
    await mkdir(join(installDir, "bin"), { recursive: true });
    await writeFile(join(installDir, "bin/tool"), Buffer.from([0, 255, 1, 254, 10]));
    await writeFile(join(installDir, "secrets.json"), "{}"); await chmod(join(installDir, "secrets.json"), 0o600);
    await writeFile(join(installDir, "app.js"), "v1");
    const before = await snapshot(installDir);
    const u = updater({ moduleSmokeCheck: async () => ({ ok: false, detail: "notes module failed" }) });
    const res = await u.applyRelease(release("1.1.0", [file("app.js", "v2"), file("new.js", "new")]));
    expect(res).toMatchObject({ ok: false, code: "gate_failed_rolled_back", rolledBack: true });
    expect(await snapshot(installDir)).toEqual(before);
    expect(await u.readBuildStamp()).toMatchObject({ version: "1.0.0", state: "ready" });
    expect((await u.listReceipts())[0]).toMatchObject({ outcome: "rolled_back", reason: "notes module failed", gate: { signals: { signatureValid: true, baselineSelfCheck: true, moduleSmokeTests: false } } });
  });

  test("a smoke check that throws also rolls back", async () => {
    await writeFile(join(installDir, "app.js"), "v1");
    const u = updater({ moduleSmokeCheck: async () => { throw new Error("host down"); } });
    expect(await u.applyRelease(release("1.1.0", [file("app.js", "v2")]))).toMatchObject({ ok: false, rolledBack: true });
    expect(await readFile(join(installDir, "app.js"), "utf8")).toBe("v1");
  });

  test("signal 2 is a real integrity check: a file that does not end with the signed hash fails the gate", async () => {
    await writeFile(join(installDir, "app.js"), "v1");
    const u = updater();
    // Same path twice: the second write wins, so the first entry's hash no longer matches the disk.
    const res = await u.applyRelease(release("1.1.0", [file("app.js", "first"), file("app.js", "second")]));
    expect(res).toMatchObject({ ok: false, rolledBack: true });
    if (!res.ok) expect(res.receipt.gate.signals.baselineSelfCheck).toBe(false);
    expect(await readFile(join(installDir, "app.js"), "utf8")).toBe("v1");
  });

  test("a replayed or older signed release never downgrades", async () => {
    const u = updater();
    expect((await u.applyRelease(release("1.2.0", [file("a.js", "2")]))).ok).toBe(true);
    expect(await u.applyRelease(release("1.2.0", [file("a.js", "2")]))).toMatchObject({ ok: false, code: "not_newer" });
    expect(await u.applyRelease(release("1.1.9", [file("a.js", "old")]))).toMatchObject({ ok: false, code: "not_newer" });
    expect(await u.applyRelease(release("1.3.0-beta.1", [file("a.js", "b")]))).toMatchObject({ ok: true });
    expect(await readFile(join(installDir, "a.js"), "utf8")).toBe("b");
    const receipts = await u.listReceipts();
    expect(receipts.map(r => r.outcome)).toEqual(["applied", "refused", "refused", "applied"]); // newest first
  });

  test("channels: a release from another channel is refused until the person switches", async () => {
    const u = updater();
    expect(await u.applyRelease(release("1.1.0", [file("a.js", "x")], { channel: "beta" }))).toMatchObject({ ok: false, code: "channel_mismatch" });
    expect((await u.setChannel("beta")).channel).toBe("beta");
    expect(await u.getChannel()).toBe("beta");
    expect(await u.applyRelease(release("1.1.0", [file("a.js", "x")], { channel: "beta" }))).toMatchObject({ ok: true });
    await expect(u.setChannel("canary" as never)).rejects.toThrow("Unsupported release channel");
  });
});

describe("A-082 owner edits survive updates", () => {
  test("untouched files are replaced, edited JSON merged, other edits kept both; earlier kept copies are never overwritten", async () => {
    const u = updater();
    const v1 = [file("a.js", "a1"), file("conf/settings.json", JSON.stringify({ theme: "light", font: 12 }), { mergeableJson: true }), file("notes.md", "n1")];
    expect((await u.applyRelease(release("1.1.0", v1))).ok).toBe(true);
    await writeFile(join(installDir, "conf/settings.json"), JSON.stringify({ theme: "dark", font: 12 }));
    await writeFile(join(installDir, "notes.md"), "owner wrote this");
    const res = await u.applyRelease(release("1.2.0", [file("a.js", "a2"), file("conf/settings.json", JSON.stringify({ theme: "light", font: 14, lang: "pl" }), { mergeableJson: true }), file("notes.md", "n2")]));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Object.fromEntries(res.receipt.ownerEdits.map(e => [e.path, e.action]))).toEqual({ "a.js": "replaced", "conf/settings.json": "merged", "notes.md": "kept_both" });
    expect(JSON.parse(await readFile(join(installDir, "conf/settings.json"), "utf8"))).toEqual({ theme: "dark", font: 12, lang: "pl" });
    expect(await readFile(join(installDir, "notes.md.owner-keep"), "utf8")).toBe("owner wrote this");
    await writeFile(join(installDir, "notes.md"), "owner again");
    const third = await u.applyRelease(release("1.3.0", [file("notes.md", "n3")]));
    expect(third.ok && third.receipt.ownerEdits[0]).toEqual({ path: "notes.md", action: "kept_both", keptCopyPath: "notes.md.owner-keep-2" });
    expect(await readFile(join(installDir, "notes.md.owner-keep"), "utf8")).toBe("owner wrote this");
    expect(await readFile(join(installDir, "notes.md.owner-keep-2"), "utf8")).toBe("owner again");
  });

  test("a deleted required part returns with the update, or the update refuses when the release lacks it", async () => {
    const u = updater();
    await u.recordBaseline([{ path: "modules/core.js", content: "core", required: true }, { path: "modules/extra.js", content: "extra", required: true }]);
    const refused = await u.applyRelease(release("1.1.0", [file("modules/core.js", "core2", { required: true })]));
    expect(refused).toMatchObject({ ok: false, code: "required_part_removed" });
    if (!refused.ok) expect(refused.receipt.reason).toContain("modules/extra.js");
    const ok = await u.applyRelease(release("1.1.0", [file("modules/core.js", "core2", { required: true }), file("modules/extra.js", "extra2", { required: true })]));
    expect(ok.ok && ok.receipt.ownerEdits.map(e => e.action)).toEqual(["restored_required", "restored_required"]);
    const strict = updater({ missingRequiredPolicy: "refuse" });
    await rm(join(installDir, "modules/extra.js"));
    expect(await strict.applyRelease(release("1.2.0", [file("modules/core.js", "c3", { required: true }), file("modules/extra.js", "e3", { required: true })]))).toMatchObject({ ok: false, code: "required_part_removed" });
  });
});

describe("A-083 build stamp and startup guard", () => {
  test("ok, relaunch on a newer build, wait while a live updater runs, recover after it died", async () => {
    await writeFile(join(installDir, "app.js"), "v1");
    let alive = true;
    const u = updater({ isProcessAlive: () => alive });
    expect((await u.checkStartupGuard()).action).toBe("ok");
    expect((await u.checkStartupGuard("b-old")).action).toBe("relaunch");
    // Simulate an updater that died mid-update: backup taken, file half-written, stamp says updating.
    const backup = await u.backups.createBackup(installDir, { label: "pre" });
    await writeFile(join(installDir, "app.js"), "half-written");
    const stamp = await u.readBuildStamp();
    await writeFile(join(stateDir, "build-stamp.json"), JSON.stringify({ ...stamp, state: "updating", pid: 999999, backupId: backup.archive.id }));
    const waiting = await u.checkStartupGuard();
    expect(waiting.action).toBe("wait");
    expect(waiting.action === "wait" && waiting.reason.length > 0).toBe(true);
    expect(await u.recoverInterruptedUpdate()).toEqual({ recovered: false }); // updater still alive
    expect(await u.applyRelease(release("1.1.0", [file("app.js", "v2")]))).toMatchObject({ ok: false, code: "update_in_progress" });
    alive = false;
    expect((await u.checkStartupGuard()).action).toBe("recover");
    const rec = await u.recoverInterruptedUpdate();
    expect(rec.recovered).toBe(true);
    expect(await readFile(join(installDir, "app.js"), "utf8")).toBe("v1");
    expect(await u.readBuildStamp()).toMatchObject({ state: "ready", version: "1.0.0" });
    expect((await u.readBuildStamp()).pid).toBeUndefined();
    expect((await u.checkStartupGuard()).action).toBe("ok");
  });

  test("two updates at once: one runs, the other is refused", async () => {
    let release1!: () => void, entered!: () => void;
    const hold = new Promise<void>(r => (release1 = r)), inside = new Promise<void>(r => (entered = r));
    const u = updater({ moduleSmokeCheck: async () => { entered(); await hold; return { ok: true }; } });
    const first = u.applyRelease(release("1.1.0", [file("a.js", "1")]));
    await inside; // first update holds the lock now
    expect(await u.applyRelease(release("1.2.0", [file("a.js", "2")]))).toMatchObject({ ok: false, code: "update_in_progress" });
    release1();
    expect((await first).ok).toBe(true);
  });

  test("a lock left by a dead process is taken over", async () => {
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, "update.lock"), "999999");
    const u = updater({ isProcessAlive: pid => pid === process.pid });
    expect((await u.applyRelease(release("1.1.0", [file("a.js", "1")]))).ok).toBe(true);
  });
});

describe("A-091 backup and restore with preview", () => {
  test("preview counts categories; restore on a clean folder reproduces bytes and modes", async () => {
    const src = join(dir, "data");
    await mkdir(join(src, "notes"), { recursive: true }); await mkdir(join(src, "memory"), { recursive: true }); await mkdir(join(src, "settings"), { recursive: true });
    await writeFile(join(src, "notes/a.md"), "# A"); await writeFile(join(src, "memory/m.bin"), Buffer.from([0, 1, 2, 200]));
    await writeFile(join(src, "settings/key.json"), "{}"); await chmod(join(src, "settings/key.json"), 0o600);
    const b = new BackupManager({ backupsDir: join(dir, "backups") });
    const { archivePath, preview } = await b.createBackup(src, { label: "manual" });
    expect(preview.categories).toEqual({ settings: 1, notes: 1, memory: 1, runtime: 0 });
    expect(preview.totalFiles).toBe(3);
    expect(JSON.stringify(preview)).not.toContain('"content"');
    expect((await stat(archivePath)).mode & 0o777).toBe(0o600);
    const clean = join(dir, "clean-machine");
    await b.restoreBackup(archivePath, clean);
    expect(await snapshot(clean)).toEqual(await snapshot(src));
  });

  test("unsafe, tampered, duplicate or malformed archives are refused before anything is written", async () => {
    const b = new BackupManager({ backupsDir: join(dir, "backups") });
    const entry = (path: string, bytes = "x") => ({ path, category: "runtime", sha256: sha256(Buffer.from(bytes)), sizeBytes: bytes.length, content: Buffer.from(bytes).toString("base64"), encoding: "base64", mode: 0o644 });
    const cases: [string, unknown, string][] = [
      ["traversal", { version: 1, id: "t", label: "x", createdAt: "", entries: [entry("ok.txt"), entry("../evil.txt")] }, "unsafe_archive_path"],
      ["absolute", { version: 1, id: "t", label: "x", createdAt: "", entries: [entry("/etc/evil")] }, "unsafe_archive_path"],
      ["drive", { version: 1, id: "t", label: "x", createdAt: "", entries: [entry("C:/evil")] }, "unsafe_archive_path"],
      ["tampered", { version: 1, id: "t", label: "x", createdAt: "", entries: [{ ...entry("a.txt"), content: Buffer.from("y").toString("base64") }] }, "checksum_mismatch"],
      ["duplicate", { version: 1, id: "t", label: "x", createdAt: "", entries: [entry("a.txt"), entry("a.txt")] }, "invalid_archive"],
      ["bad mode", { version: 1, id: "t", label: "x", createdAt: "", entries: [{ ...entry("a.txt"), mode: 0o4777 }] }, "invalid_archive"],
      ["not json", "{", "invalid_archive"],
    ];
    for (const [name, archive, code] of cases) {
      const p = join(dir, `${name}.json`);
      await writeFile(p, typeof archive === "string" ? archive : JSON.stringify(archive));
      const target = join(dir, `target-${name.replace(" ", "-")}`);
      const err = await b.restoreBackup(p, target).catch(e => e);
      expect(err).toBeInstanceOf(BackupError);
      expect((err as BackupError).code).toBe(code as never);
      expect(await readdir(target).catch(() => [])).toEqual([]);
    }
    expect(() => assertSafeArchivePath("a//b")).toThrow();
  });

  test("restore refuses to write through a symlinked folder in the target", async () => {
    const src = join(dir, "src"); await mkdir(join(src, "notes"), { recursive: true });
    await writeFile(join(src, "notes/a.md"), "a");
    const b = new BackupManager({ backupsDir: join(dir, "backups") });
    const { archivePath } = await b.createBackup(src);
    const target = join(dir, "target"), outside = join(dir, "outside");
    await mkdir(target, { recursive: true }); await mkdir(outside, { recursive: true });
    await symlink(outside, join(target, "notes"));
    const err = await b.restoreBackup(archivePath, target).catch(e => e);
    expect((err as BackupError).code).toBe("unsafe_archive_path");
    expect(await readdir(outside)).toEqual([]);
  });
});

test("compareVersions follows semver precedence", () => {
  const order = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.10.0", "2.0.0"];
  for (let i = 0; i < order.length - 1; i++) expect(compareVersions(order[i]!, order[i + 1]!)).toBeLessThan(0);
  expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  expect(Number.isNaN(compareVersions("x", "1.0.0"))).toBe(true);
});
