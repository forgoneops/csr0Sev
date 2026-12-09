import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UpdaterService, generateReleaseKeypair, sha256, signRelease } from "../../updater/src/index.ts";
import { createUpdaterApi } from "../src/updater-api.ts";

let root = "";
let installDir = "";
let stateDir = "";
let updater: UpdaterService;
const keys = generateReleaseKeypair();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "shell-updater-api-"));
  installDir = join(root, "install");
  stateDir = join(root, "state");
  await mkdir(installDir, { recursive: true });
  updater = new UpdaterService({
    installDir,
    stateDir,
    trustedPublicKeys: { test: keys.publicKeyPem },
    initialVersion: "1.0.0",
    initialBuildId: "build-1",
    moduleSmokeCheck: async () => ({ ok: true }),
    isProcessAlive: () => false,
  });
});

afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

function release() {
  const content = "updated";
  return signRelease({
    version: "1.1.0",
    buildId: "build-2",
    channel: "stable",
    publishedAt: "2026-12-07T00:00:00.000Z",
    changelog: { en: "update", pl: "aktualizacja" },
    files: [{ path: "app.js", content, sha256: sha256(content) }],
  }, keys.privateKeyPem, "test");
}

async function call(api: ReturnType<typeof createUpdaterApi>, method: string, path: string, headers?: Record<string, string>) {
  const response = await api(new Request("http://local.test" + path, { method, headers }));
  if (!response) throw new Error("Updater API did not handle " + path);
  return { status: response.status, data: await response.json() as any };
}

describe("owner-only updater API", () => {
  test("status returns build, channel and recent receipt; backup preview exposes metadata only", async () => {
    await writeFile(join(installDir, "app.js"), "current");
    const applied = await updater.applyRelease(release());
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const api = createUpdaterApi(updater);

    const status = await call(api, "GET", "/api/updater/status");
    expect(status.status).toBe(200);
    expect(status.data.stamp).toMatchObject({ version: "1.1.0", buildId: "build-2", channel: "stable", state: "ready" });
    expect(status.data.latestReceipt).toMatchObject({ outcome: "applied", backupId: applied.receipt.backupId });

    const preview = await call(api, "GET", "/api/updater/backups/" + applied.receipt.backupId + "/preview");
    expect(preview.status).toBe(200);
    expect(preview.data.preview.entries).toEqual([
      expect.objectContaining({ path: "app.js", category: "runtime", sizeBytes: 7 }),
    ]);
    expect(preview.data.preview.entries[0]).not.toHaveProperty("content");
    expect((await call(api, "GET", "/api/updater/backups/%2e%2e%2fsecrets/preview")).status).toBe(404);
  });

  test("agent identity cannot read status, preview backups or trigger recovery", async () => {
    const api = createUpdaterApi(updater);
    for (const [method, path] of [
      ["GET", "/api/updater/status"],
      ["GET", "/api/updater/backups/00000000-0000-4000-8000-000000000000/preview"],
      ["POST", "/api/updater/recover"],
    ]) {
      expect((await call(api, method!, path!, { "x-caesar-role": "agent" })).status).toBe(403);
    }
  });

  test("recovery endpoint reports rollback outcome and restores the referenced backup", async () => {
    await writeFile(join(installDir, "app.js"), "before");
    const backup = await updater.backups.createBackup(installDir, { label: "pre-update" });
    await writeFile(join(installDir, "app.js"), "partial");
    const stamp = await updater.readBuildStamp();
    await writeFile(join(stateDir, "build-stamp.json"), JSON.stringify({
      ...stamp,
      version: "1.1.0",
      buildId: "build-2",
      state: "updating",
      pid: 987654321,
      backupId: backup.archive.id,
    }));

    const api = createUpdaterApi(updater);
    const recovered = await call(api, "POST", "/api/updater/recover");
    expect(recovered.status).toBe(200);
    expect(recovered.data).toMatchObject({ ok: true, recovered: true, receipt: { outcome: "rolled_back", backupId: backup.archive.id } });
    expect(await readFile(join(installDir, "app.js"), "utf8")).toBe("before");
    expect((await call(api, "GET", "/api/updater/status")).data.stamp).toMatchObject({ version: "1.1.0", state: "ready" });
  });
});
