import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { BackupManager } from "./backup.ts";
import { sha256, verifySignedRelease } from "./signing.ts";
import type {
  BuildStamp,
  OwnerEditDisposition,
  ReleaseChannel,
  SignedRelease,
  StartupGuardResult,
  ThreeSignalGateResult,
  UpdateReceipt,
} from "./types.ts";

interface BaselineFileRecord {
  sha256: string;
  required: boolean;
}

type BaselineMap = Record<string, BaselineFileRecord>;

export interface UpdaterServiceOptions {
  installDir: string;
  stateDir: string;
  trustedPublicKeys: Readonly<Record<string, string>>;
  initialVersion?: string;
  initialBuildId?: string;
  initialChannel?: ReleaseChannel;
  /**
   * Signal 2 is always the built-in integrity check (every written file has the release's hash).
   * This optional hook adds an app-level self-check against the pre-update baseline on top of it.
   */
  baselineSelfCheck?: (ctx: { installDir: string; fromVersion: string; toVersion: string }) => Promise<{ ok: boolean; detail?: string }>;
  /** Signal 3: module smoke tests after update. Required: there is no default that passes. */
  moduleSmokeCheck: () => Promise<{ ok: boolean; detail?: string }>;
  /** Liveness of the process that marked an update in progress; default asks the OS. */
  isProcessAlive?: (pid: number) => boolean;
  /** A-082: how to handle a deleted required module/file during update ("restore" or "refuse"). */
  missingRequiredPolicy?: "restore" | "refuse";
  clock?: () => Date;
}

const VALID_CHANNELS = new Set<ReleaseChannel>(["stable", "beta", "nightly"]);

/** Semver order; a pre-release sorts before its release. Returns <0, 0, >0. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
    if (!m) return null;
    return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
  };
  const x = parse(a), y = parse(b);
  if (!x || !y) return Number.NaN;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i]! - y.nums[i]!;
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

const defaultIsProcessAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; }
  catch (err: unknown) { return (err as NodeJS.ErrnoException)?.code === "EPERM"; }
};

/** Never overwrite an earlier kept copy: name.owner-keep, name.owner-keep-2, ... */
function freeKeepPath(installDir: string, rel: string): string {
  let candidate = `${rel}.owner-keep`;
  for (let n = 2; existsSync(join(installDir, candidate)); n++) candidate = `${rel}.owner-keep-${n}`;
  return candidate;
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${randomUUID()}`;
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fh = await open(tmp, "wx", 0o600);
    await fh.writeFile(JSON.stringify(data, null, 2));
    await fh.sync();
    await fh.close();
    fh = undefined;
    await rename(tmp, filePath);
  } catch (err) {
    try {
      await fh?.close();
    } catch {}
    try {
      await rm(tmp, { force: true });
    } catch {}
    throw err;
  }
}

async function readJsonIfExists<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw err;
  }
}

function mergeJsonObjects(base: Record<string, unknown>, owner: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = structuredClone(base);
  for (const [k, v] of Object.entries(owner)) {
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      out[k] &&
      typeof out[k] === "object" &&
      !Array.isArray(out[k])
    ) {
      out[k] = mergeJsonObjects(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      out[k] = structuredClone(v);
    }
  }
  return out;
}

export class UpdaterService {
  readonly installDir: string;
  readonly stateDir: string;
  readonly backups: BackupManager;
  private readonly trustedPublicKeys: Readonly<Record<string, string>>;
  private readonly baselineSelfCheck: NonNullable<UpdaterServiceOptions["baselineSelfCheck"]>;
  private readonly moduleSmokeCheck: UpdaterServiceOptions["moduleSmokeCheck"];
  private readonly isProcessAlive: (pid: number) => boolean;
  private readonly lockPath: string;
  private readonly missingRequiredPolicy: "restore" | "refuse";
  private readonly clock: () => Date;
  private readonly stampPath: string;
  private readonly receiptsPath: string;
  private readonly baselinePath: string;
  private readonly initialVersion: string;
  private readonly initialBuildId: string;
  private readonly initialChannel: ReleaseChannel;

  constructor(options: UpdaterServiceOptions) {
    this.installDir = resolve(options.installDir);
    this.stateDir = resolve(options.stateDir);
    this.backups = new BackupManager({ backupsDir: join(this.stateDir, "backups"), clock: options.clock });
    this.trustedPublicKeys = options.trustedPublicKeys;
    this.baselineSelfCheck = options.baselineSelfCheck ?? (async () => ({ ok: true }));
    if (typeof options.moduleSmokeCheck !== "function") throw new TypeError("moduleSmokeCheck is required (gate signal 3).");
    this.moduleSmokeCheck = options.moduleSmokeCheck;
    this.isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
    this.lockPath = join(this.stateDir, "update.lock");
    this.missingRequiredPolicy = options.missingRequiredPolicy ?? "restore";
    this.clock = options.clock ?? (() => new Date());
    this.stampPath = join(this.stateDir, "build-stamp.json");
    this.receiptsPath = join(this.stateDir, "receipts.json");
    this.baselinePath = join(this.stateDir, "baseline-hashes.json");
    this.initialVersion = options.initialVersion ?? "0.1.0";
    this.initialBuildId = options.initialBuildId ?? "build-initial";
    this.initialChannel = options.initialChannel ?? "stable";
  }

  async readBuildStamp(): Promise<BuildStamp> {
    const existing = await readJsonIfExists<BuildStamp>(this.stampPath);
    if (existing) return existing;
    const initial: BuildStamp = {
      version: this.initialVersion,
      buildId: this.initialBuildId,
      channel: this.initialChannel,
      state: "ready",
      updatedAt: this.clock().toISOString(),
    };
    await atomicWriteJson(this.stampPath, initial);
    return initial;
  }

  /**
   * A-083: Startup & running-window guard.
   * - Never start against a runtime being replaced (`state === "updating"` -> wait + reason).
   * - If an already-open window sees a newer buildId on disk -> relaunch.
   */
  async checkStartupGuard(runningBuildId?: string): Promise<StartupGuardResult> {
    const stamp = await this.readBuildStamp();
    if (stamp.state === "updating") {
      if (stamp.pid !== undefined && !this.isProcessAlive(stamp.pid)) {
        return {
          action: "recover",
          reason: `The update to ${stamp.version} stopped before it finished; the previous version will be restored.`,
          stamp,
        };
      }
      return {
        action: "wait",
        reason: stamp.reason ?? `Update to ${stamp.version} is currently in progress; wait until replacement finishes.`,
        stamp,
      };
    }
    if (runningBuildId && runningBuildId !== stamp.buildId) {
      return {
        action: "relaunch",
        reason: `Newer build '${stamp.buildId}' (${stamp.version}) is installed; relaunch from '${runningBuildId}'.`,
        stamp,
        runningBuildId,
      };
    }
    return { action: "ok", stamp };
  }

  async getChannel(): Promise<ReleaseChannel> {
    return (await this.readBuildStamp()).channel;
  }

  async setChannel(channel: ReleaseChannel): Promise<BuildStamp> {
    if (!VALID_CHANNELS.has(channel)) {
      throw new TypeError(`Unsupported release channel '${String(channel)}'.`);
    }
    const stamp = await this.readBuildStamp();
    const next: BuildStamp = { ...stamp, channel, updatedAt: this.clock().toISOString() };
    await atomicWriteJson(this.stampPath, next);
    return next;
  }

  async listReceipts(): Promise<UpdateReceipt[]> {
    return (await readJsonIfExists<UpdateReceipt[]>(this.receiptsPath)) ?? [];
  }

  private async appendReceipt(receipt: UpdateReceipt): Promise<void> {
    const list = await this.listReceipts();
    list.unshift(receipt);
    await atomicWriteJson(this.receiptsPath, list);
  }

  /**
   * Records a baseline of currently installed files (useful for initial install
   * before any update runs so A-082 can detect owner edits and deleted required parts).
   */
  async recordBaseline(files: Array<{ path: string; content: string; required?: boolean }>): Promise<void> {
    const map: BaselineMap = {};
    for (const f of files) {
      map[f.path] = { sha256: sha256(f.content), required: f.required === true };
    }
    await atomicWriteJson(this.baselinePath, map);
  }

  /**
   * One update at a time across processes: an exclusive lock file holding the updater's pid.
   * A lock left by a dead process is taken over.
   */
  private async takeLock(): Promise<boolean> {
    await mkdir(this.stateDir, { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fh = await open(this.lockPath, "wx", 0o600);
        await fh.writeFile(String(process.pid));
        await fh.close();
        return true;
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
        const holder = Number((await readFile(this.lockPath, "utf8").catch(() => "")).trim());
        if (Number.isInteger(holder) && holder > 0 && this.isProcessAlive(holder)) return false;
        await rm(this.lockPath, { force: true });
      }
    }
    return false;
  }

  /**
   * A-083: undo an update that was interrupted (the updater died while the stamp said "updating").
   * Restores the pre-update backup, marks the stamp ready again, and writes a receipt.
   */
  async recoverInterruptedUpdate(): Promise<{ recovered: boolean; receipt?: UpdateReceipt }> {
    const stamp = await this.readBuildStamp();
    if (stamp.state !== "updating" || (stamp.pid !== undefined && this.isProcessAlive(stamp.pid))) return { recovered: false };
    if (!(await this.takeLock())) return { recovered: false };
    try {
      const startedAt = this.clock().toISOString();
      if (stamp.backupId) {
        await this.backups.restoreBackup(this.backups.archivePathFor(stamp.backupId), this.installDir, { clearTarget: true });
      }
      const { pid: _p, backupId: _b, reason: _r, ...rest } = stamp;
      await atomicWriteJson(this.stampPath, { ...rest, state: "ready", updatedAt: this.clock().toISOString() } satisfies BuildStamp);
      const receipt: UpdateReceipt = {
        id: randomUUID(), fromVersion: stamp.version, toVersion: stamp.version, channel: stamp.channel,
        outcome: "rolled_back", reason: stamp.backupId ? "Interrupted update undone from the pre-update backup." : "Interrupted update had no backup yet; nothing was changed.",
        ...(stamp.backupId ? { backupId: stamp.backupId } : {}), ownerEdits: [],
        gate: { ok: false, signals: { signatureValid: false, baselineSelfCheck: false, moduleSmokeTests: false }, details: ["interrupted"] },
        startedAt, finishedAt: this.clock().toISOString(),
      };
      await this.appendReceipt(receipt);
      return { recovered: true, receipt };
    } finally {
      await rm(this.lockPath, { force: true });
    }
  }

  async applyRelease(
    release: SignedRelease,
  ): Promise<
    | { ok: true; receipt: UpdateReceipt; stamp: BuildStamp }
    | { ok: false; code: string; rolledBack: boolean; receipt: UpdateReceipt }
  > {
    if (!(await this.takeLock())) {
      const stamp = await this.readBuildStamp();
      return { ok: false, code: "update_in_progress", rolledBack: false, receipt: await this.refusal(stamp, release, "Another update is already in progress.", false) };
    }
    try {
      return await this.applyReleaseLocked(release);
    } finally {
      await rm(this.lockPath, { force: true });
    }
  }

  private async refusal(stamp: BuildStamp, release: SignedRelease, reason: string, signatureValid: boolean): Promise<UpdateReceipt> {
    const now = this.clock().toISOString();
    const receipt: UpdateReceipt = {
      id: randomUUID(), fromVersion: stamp.version, toVersion: release?.payload?.version ?? "unknown",
      channel: release?.payload?.channel ?? stamp.channel, outcome: "refused", reason, ownerEdits: [],
      gate: { ok: false, signals: { signatureValid, baselineSelfCheck: false, moduleSmokeTests: false }, details: [reason] },
      startedAt: now, finishedAt: now,
    };
    await this.appendReceipt(receipt);
    return receipt;
  }

  private async applyReleaseLocked(
    release: SignedRelease,
  ): Promise<
    | { ok: true; receipt: UpdateReceipt; stamp: BuildStamp }
    | { ok: false; code: string; rolledBack: boolean; receipt: UpdateReceipt }
  > {
    const startedAt = this.clock().toISOString();
    const currentStamp = await this.readBuildStamp();
    const toVersion = release?.payload?.version ?? "unknown";
    const channel = release?.payload?.channel ?? currentStamp.channel;

    // A-083: refuse overlapping update
    if (currentStamp.state === "updating") {
      const receipt: UpdateReceipt = {
        id: randomUUID(),
        fromVersion: currentStamp.version,
        toVersion,
        channel,
        outcome: "refused",
        reason: "Another update is already in progress.",
        ownerEdits: [],
        gate: {
          ok: false,
          signals: { signatureValid: false, baselineSelfCheck: false, moduleSmokeTests: false },
          details: ["Update lock already held."],
        },
        startedAt,
        finishedAt: this.clock().toISOString(),
      };
      await this.appendReceipt(receipt);
      return { ok: false, code: "update_in_progress", rolledBack: false, receipt };
    }

    // Signal 1: Mandatory Ed25519 signature + file checksum verification (NO bypass)
    const sigCheck = verifySignedRelease(release, this.trustedPublicKeys);
    if (!sigCheck.ok) {
      const receipt: UpdateReceipt = {
        id: randomUUID(),
        fromVersion: currentStamp.version,
        toVersion,
        channel,
        outcome: "refused",
        reason: sigCheck.reason,
        ownerEdits: [],
        gate: {
          ok: false,
          signals: { signatureValid: false, baselineSelfCheck: false, moduleSmokeTests: false },
          details: [sigCheck.reason],
        },
        startedAt,
        finishedAt: this.clock().toISOString(),
      };
      await this.appendReceipt(receipt);
      return { ok: false, code: sigCheck.code, rolledBack: false, receipt };
    }

    if (release.payload.channel !== currentStamp.channel) {
      const reason = `Release channel '${release.payload.channel}' does not match configured channel '${currentStamp.channel}'.`;
      const receipt: UpdateReceipt = {
        id: randomUUID(),
        fromVersion: currentStamp.version,
        toVersion,
        channel: release.payload.channel,
        outcome: "refused",
        reason,
        ownerEdits: [],
        gate: {
          ok: false,
          signals: { signatureValid: true, baselineSelfCheck: false, moduleSmokeTests: false },
          details: [reason],
        },
        startedAt,
        finishedAt: this.clock().toISOString(),
      };
      await this.appendReceipt(receipt);
      return { ok: false, code: "channel_mismatch", rolledBack: false, receipt };
    }

    // A replayed or older signed release must never downgrade the install.
    if (!(compareVersions(release.payload.version, currentStamp.version) > 0)) {
      const reason = `Release ${release.payload.version} is not newer than installed ${currentStamp.version}.`;
      return { ok: false, code: "not_newer", rolledBack: false, receipt: await this.refusal(currentStamp, release, reason, true) };
    }

    // A-082: detect deleted required parts before applying
    const baseline = (await readJsonIfExists<BaselineMap>(this.baselinePath)) ?? {};
    const missingRequired: string[] = [];
    for (const [relPath, meta] of Object.entries(baseline)) {
      if (!meta.required) continue;
      try {
        await stat(join(this.installDir, relPath));
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          missingRequired.push(relPath);
        }
      }
    }

    const releasePaths = new Set(release.payload.files.map((f) => f.path));
    const unrecoverable = missingRequired.filter((p) => !releasePaths.has(p));
    if (unrecoverable.length > 0) {
      // "restore" can only bring back what the release carries; anything else would stay missing.
      const reason = `Required part(s) removed and not in this release: ${unrecoverable.join(", ")}.`;
      return { ok: false, code: "required_part_removed", rolledBack: false, receipt: await this.refusal(currentStamp, release, reason, true) };
    }
    if (missingRequired.length > 0 && this.missingRequiredPolicy === "refuse") {
      const reason = `Required part(s) removed before update: ${missingRequired.join(", ")}.`;
      const receipt: UpdateReceipt = {
        id: randomUUID(),
        fromVersion: currentStamp.version,
        toVersion,
        channel,
        outcome: "refused",
        reason,
        ownerEdits: [],
        gate: {
          ok: false,
          signals: { signatureValid: true, baselineSelfCheck: false, moduleSmokeTests: false },
          details: [reason],
        },
        startedAt,
        finishedAt: this.clock().toISOString(),
      };
      await this.appendReceipt(receipt);
      return { ok: false, code: "required_part_removed", rolledBack: false, receipt };
    }

    // Pre-update backup (A-081, A-091)
    const preBackup = await this.backups.createBackup(this.installDir, {
      label: `pre-update-${currentStamp.version}-to-${toVersion}`,
    });

    // Mark build-stamp as updating so no new process starts against a half-replaced runtime (A-083)
    await atomicWriteJson(this.stampPath, {
      ...currentStamp,
      state: "updating",
      updatedAt: this.clock().toISOString(),
      reason: `Updating from ${currentStamp.version} to ${toVersion}`,
      pid: process.pid,
      backupId: preBackup.archive.id,
    } satisfies BuildStamp);

    const ownerEdits: OwnerEditDisposition[] = [];
    const nextBaseline: BaselineMap = {};

    try {
      await mkdir(this.installDir, { recursive: true });
      for (const file of release.payload.files) {
        const dest = join(this.installDir, file.path);
        await mkdir(dirname(dest), { recursive: true });
        nextBaseline[file.path] = { sha256: file.sha256, required: file.required === true };

        let existingContent: string | null = null;
        try {
          existingContent = await readFile(dest, "utf8");
        } catch (err: unknown) {
          if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
        }

        const prevMeta = baseline[file.path];
        if (existingContent === null) {
          await writeFile(dest, file.content, "utf8");
          ownerEdits.push({
            path: file.path,
            action: missingRequired.includes(file.path) ? "restored_required" : "replaced",
          });
        } else if (!prevMeta || sha256(existingContent) === prevMeta.sha256) {
          // Untouched since last release -> safe to replace
          await writeFile(dest, file.content, "utf8");
          ownerEdits.push({ path: file.path, action: "replaced" });
        } else if (file.mergeableJson) {
          // Owner edited a mergeable JSON config -> merge cleanly
          try {
            const baseObj = JSON.parse(file.content) as Record<string, unknown>;
            const ownerObj = JSON.parse(existingContent) as Record<string, unknown>;
            if (baseObj && typeof baseObj === "object" && !Array.isArray(baseObj) && ownerObj && typeof ownerObj === "object" && !Array.isArray(ownerObj)) {
              const merged = mergeJsonObjects(baseObj, ownerObj);
              await writeFile(dest, JSON.stringify(merged, null, 2), "utf8");
              ownerEdits.push({ path: file.path, action: "merged" });
              continue;
            }
          } catch {}
          const keptCopyPath = freeKeepPath(this.installDir, file.path);
          await writeFile(join(this.installDir, keptCopyPath), existingContent, "utf8");
          await writeFile(dest, file.content, "utf8");
          ownerEdits.push({ path: file.path, action: "kept_both", keptCopyPath });
        } else {
          // Owner edited a non-mergeable file -> keep both!
          const keptCopyPath = freeKeepPath(this.installDir, file.path);
          await writeFile(join(this.installDir, keptCopyPath), existingContent, "utf8");
          await writeFile(dest, file.content, "utf8");
          ownerEdits.push({ path: file.path, action: "kept_both", keptCopyPath });
        }
      }

      // Signal 2 & Signal 3 of the three-signal gate
      // Signal 2: every file the release wrote as-is must now hash to the release's value.
      const merged = new Set(ownerEdits.filter((e) => e.action === "merged").map((e) => e.path));
      const corrupt: string[] = [];
      for (const file of release.payload.files) {
        if (merged.has(file.path)) continue;
        const onDisk = await readFile(join(this.installDir, file.path)).catch(() => null);
        if (!onDisk || sha256(onDisk) !== file.sha256) corrupt.push(file.path);
      }
      const hook = await this.baselineSelfCheck({ installDir: this.installDir, fromVersion: currentStamp.version, toVersion });
      const selfRes = corrupt.length
        ? { ok: false, detail: `Integrity check failed for: ${corrupt.join(", ")}.` }
        : hook;
      let smokeRes: { ok: boolean; detail?: string };
      try { smokeRes = await this.moduleSmokeCheck(); }
      catch (err: unknown) { smokeRes = { ok: false, detail: `Module smoke tests crashed: ${err instanceof Error ? err.message : String(err)}` }; }

      const details: string[] = [];
      if (!selfRes.ok) details.push(selfRes.detail ?? "Baseline self-check failed.");
      if (!smokeRes.ok) details.push(smokeRes.detail ?? "Module smoke tests failed.");

      const gate: ThreeSignalGateResult = {
        ok: selfRes.ok && smokeRes.ok,
        signals: {
          signatureValid: true,
          baselineSelfCheck: selfRes.ok,
          moduleSmokeTests: smokeRes.ok,
        },
        details,
      };

      if (!gate.ok) {
        // Automatic visible rollback to pre-update backup
        await this.backups.restoreBackup(preBackup.archivePath, this.installDir, { clearTarget: true });
        await atomicWriteJson(this.stampPath, {
          ...currentStamp,
          state: "ready",
          updatedAt: this.clock().toISOString(),
        } satisfies BuildStamp);
        const receipt: UpdateReceipt = {
          id: randomUUID(),
          fromVersion: currentStamp.version,
          toVersion,
          channel,
          outcome: "rolled_back",
          reason: details.join(" "),
          backupId: preBackup.archive.id,
          ownerEdits,
          gate,
          startedAt,
          finishedAt: this.clock().toISOString(),
        };
        await this.appendReceipt(receipt);
        return { ok: false, code: "gate_failed_rolled_back", rolledBack: true, receipt };
      }

      const nextStamp: BuildStamp = {
        version: release.payload.version,
        buildId: release.payload.buildId,
        channel: release.payload.channel,
        state: "ready",
        updatedAt: this.clock().toISOString(),
      };
      await atomicWriteJson(this.baselinePath, nextBaseline);
      await atomicWriteJson(this.stampPath, nextStamp);
      const receipt: UpdateReceipt = {
        id: randomUUID(),
        fromVersion: currentStamp.version,
        toVersion,
        channel,
        outcome: "applied",
        backupId: preBackup.archive.id,
        ownerEdits,
        gate,
        startedAt,
        finishedAt: this.clock().toISOString(),
      };
      await this.appendReceipt(receipt);
      return { ok: true, receipt, stamp: nextStamp };
    } catch (err: unknown) {
      await this.backups.restoreBackup(preBackup.archivePath, this.installDir, { clearTarget: true });
      await atomicWriteJson(this.stampPath, {
        ...currentStamp,
        state: "ready",
        updatedAt: this.clock().toISOString(),
      } satisfies BuildStamp);
      const reason = err instanceof Error ? err.message : String(err);
      const receipt: UpdateReceipt = {
        id: randomUUID(),
        fromVersion: currentStamp.version,
        toVersion,
        channel,
        outcome: "rolled_back",
        reason,
        backupId: preBackup.archive.id,
        ownerEdits,
        gate: {
          ok: false,
          signals: { signatureValid: true, baselineSelfCheck: false, moduleSmokeTests: false },
          details: [reason],
        },
        startedAt,
        finishedAt: this.clock().toISOString(),
      };
      await this.appendReceipt(receipt);
      return { ok: false, code: "apply_error_rolled_back", rolledBack: true, receipt };
    }
  }
}
