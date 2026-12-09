import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { UpdaterService, generateReleaseKeypair, sha256, signRelease } from "../../../../updater/src/index.ts";

type PageHandle = {
  ev: <T = unknown>(code: string) => Promise<T>;
  tap: (selector: string, text?: string) => Promise<void>;
  shot: (name: string) => Promise<void>;
  go: () => Promise<void>;
  log: string[];
  sleep: (ms: number) => Promise<void>;
};

export async function setup({ stateFile }: { stateFile: string }) {
  const installDir = stateFile + ".install";
  const stateDir = stateFile + ".updater";
  await mkdir(installDir, { recursive: true });
  await writeFile(join(installDir, "app.js"), "version one");
  const keys = generateReleaseKeypair();
  const updater = new UpdaterService({
    installDir,
    stateDir,
    trustedPublicKeys: { browser: keys.publicKeyPem },
    initialVersion: "1.0.0",
    initialBuildId: "browser-build-1",
    moduleSmokeCheck: async () => ({ ok: true }),
    isProcessAlive: () => false,
  });
  const content = "version two";
  const release = signRelease({
    version: "1.1.0",
    buildId: "browser-build-2",
    channel: "stable",
    publishedAt: "2026-12-07T00:00:00.000Z",
    changelog: { en: "Fixture", pl: "Fixture" },
    files: [{ path: "app.js", content, sha256: sha256(content) }],
  }, keys.privateKeyPem, "browser");
  const applied = await updater.applyRelease(release);
  if (!applied.ok) throw new Error("could not prepare updater receipt fixture");

  const backup = await updater.backups.createBackup(installDir, { label: "interrupted-update" });
  const stamp = await updater.readBuildStamp();
  await writeFile(join(installDir, "app.js"), "partial update");
  await writeFile(join(stateDir, "build-stamp.json"), JSON.stringify({
    ...stamp,
    version: "1.2.0",
    buildId: "browser-build-3",
    state: "updating",
    pid: 987654321,
    backupId: backup.archive.id,
  }));
  return { serverOptions: { updater } };
}

export default async function ({ page }: {
  page: (width: number, height: number, touch?: boolean) => Promise<PageHandle>;
}) {
  const viewports = ([[1440, 900, false], [390, 844, true]] as const).filter(
    ([width]) => !process.env.SIZE || String(width) === process.env.SIZE,
  );
  if (!viewports.length) throw new Error("Unsupported updater viewport " + process.env.SIZE);

  for (const [width, height, touch] of viewports) {
    const p = await page(width, height, touch);
    await p.go();
    await p.tap("#navUpdater");
    await p.sleep(150);
    const initial = await p.ev<{
      visible: boolean;
      version: string;
      channel: string;
      status: string;
      appliedReceipt: boolean;
      previewAvailable: boolean;
      recoveryAvailable: boolean;
    }>("(() => ({ visible: !document.querySelector('#updaterView').classList.contains('hidden'), version: document.querySelector('#updaterBuildTitle').textContent, channel: document.querySelector('#updaterChannel').textContent, status: document.querySelector('#updaterStatus').textContent, appliedReceipt: document.querySelector('#updaterReceiptOutcome').textContent.includes('Update applied'), previewAvailable: !document.querySelector('#updaterBackupPreview').classList.contains('hidden'), recoveryAvailable: !document.querySelector('#updaterRecover').classList.contains('hidden') }))()");
    if (!initial.visible || initial.version !== "1.2.0" || initial.channel !== "stable" ||
        !initial.status.includes("progress") || !initial.appliedReceipt || !initial.previewAvailable || !initial.recoveryAvailable) {
      throw new Error(width + "px updater status is incomplete: " + JSON.stringify(initial));
    }
    await p.shot("updater-status-" + width);

    await p.tap("#updaterBackupPreview");
    await p.sleep(100);
    if (await p.ev<boolean>("(() => !document.querySelector('#updaterBackupDetails').classList.contains('hidden') && document.querySelector('#updaterBackupDetails').textContent.includes('app.js'))()") !== true) {
      throw new Error(width + "px backup preview did not render archive metadata");
    }
    await p.tap("#updaterRecover");
    await p.sleep(180);
    const recovered = await p.ev<{ outcome: string; recovery: string; buttonHidden: boolean }>(
      "(() => ({ outcome: document.querySelector('#updaterReceiptOutcome').textContent, recovery: document.querySelector('#updaterRecoveryOutcome').textContent, buttonHidden: document.querySelector('#updaterRecover').classList.contains('hidden') }))()",
    );
    if (!recovered.outcome.includes("rolled back") || !recovered.recovery.includes("rolled back") || !recovered.buttonHidden) {
      throw new Error(width + "px rollback outcome was not shown: " + JSON.stringify(recovered));
    }
    await p.shot("updater-rollback-" + width);
    if (p.log.length) throw new Error(width + "px browser console/page errors: " + p.log.join(" | "));
  }
}
