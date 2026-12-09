import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ProcessIdentity, ResourceOwnerRecord } from "./types.ts";

export type ProcessInspector = (pid: number) => Promise<{ alive: boolean; startTime: number | null }>;

export interface ResourceOwnerManagerOptions {
  lockFile?: string;
  inspectProcess?: ProcessInspector;
  clock?: () => Date;
}

/**
 * Default Linux process inspector reading /proc/<pid>/stat field 22 (starttime).
 * Returns { alive: false, startTime: null } when the process no longer exists.
 */
export async function defaultProcessInspector(pid: number): Promise<{ alive: boolean; startTime: number | null }> {
  if (!Number.isInteger(pid) || pid <= 0) return { alive: false, startTime: null };
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const closeParen = stat.lastIndexOf(")");
    if (closeParen === -1) return { alive: true, startTime: null };
    const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
    // Field 22 overall is index 19 after comm (field 2)
    const startTicks = Number(fields[19]);
    return { alive: true, startTime: Number.isFinite(startTicks) ? startTicks : null };
  } catch {
    return { alive: false, startTime: null };
  }
}

/**
 * A-085: One owner per resource with proof of ownership;
 * process identity is (pid + startTime); one backend per host.
 * A recycled PID (same pid, different startTime) is NEVER adopted.
 */
export class ResourceOwnerManager {
  private readonly lockFile: string | null;
  private readonly inspectProcess: ProcessInspector;
  private readonly clock: () => Date;
  private records = new Map<string, ResourceOwnerRecord>();
  private loaded = false;

  constructor(options: ResourceOwnerManagerOptions = {}) {
    this.lockFile = options.lockFile ? resolve(options.lockFile) : null;
    this.inspectProcess = options.inspectProcess ?? defaultProcessInspector;
    this.clock = options.clock ?? (() => new Date());
  }

  private key(resource: string, host: string): string {
    return `${host}\u0000${resource}`;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    if (this.lockFile) {
      try {
        const raw = await readFile(this.lockFile, "utf8");
        const parsed = JSON.parse(raw) as { records?: ResourceOwnerRecord[] };
        if (Array.isArray(parsed.records)) {
          for (const rec of parsed.records) {
            this.records.set(this.key(rec.resource, rec.host), rec);
          }
        }
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      }
    }
    this.loaded = true;
  }

  private async save(): Promise<void> {
    if (!this.lockFile) return;
    await mkdir(dirname(this.lockFile), { recursive: true });
    const tmp = `${this.lockFile}.tmp-${randomUUID()}`;
    let fh: Awaited<ReturnType<typeof open>> | undefined;
    try {
      fh = await open(tmp, "wx", 0o600);
      await fh.writeFile(JSON.stringify({ version: 1, records: [...this.records.values()] }, null, 2));
      await fh.sync();
      await fh.close();
      fh = undefined;
      await rename(tmp, this.lockFile);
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

  /**
   * Cross-process critical section: an exclusive lock file plus a fresh read of the owners file,
   * so two processes racing for the same resource cannot both win. A lock older than 10 s is stale.
   */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.lockFile) return fn();
    const lockPath = `${this.lockFile}.lock`;
    await mkdir(dirname(lockPath), { recursive: true });
    for (let attempt = 0; ; attempt++) {
      try {
        const fh = await open(lockPath, "wx", 0o600);
        await fh.writeFile(String(process.pid));
        await fh.close();
        break;
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
        const st = await stat(lockPath).catch(() => null);
        if (st && this.clockMs() - st.mtimeMs > 10_000) { await rm(lockPath, { force: true }); continue; }
        if (attempt > 500) throw new Error("Resource owner lock is busy.");
        await Bun.sleep(5 + Math.floor(Math.random() * 10));
      }
    }
    try {
      this.loaded = false;
      this.records.clear();
      await this.load();
      return await fn();
    } finally {
      await rm(lockPath, { force: true });
    }
  }
  private clockMs() { return Date.now(); } // lock staleness is wall-clock, independent of the injected clock

  private async isRecordAlive(rec: ResourceOwnerRecord): Promise<boolean> {
    const live = await this.inspectProcess(rec.owner.pid);
    if (!live.alive) return false;
    // A-085: if the OS recycled the PID, startTime will NOT match -> do not adopt!
    return live.startTime !== null && live.startTime === rec.owner.startTime;
  }

  async acquire(
    resource: string,
    host: string,
    owner: ProcessIdentity,
  ): Promise<
    | { ok: true; record: ResourceOwnerRecord }
    | { ok: false; code: "already_owned" | "invalid_identity"; currentOwner?: ResourceOwnerRecord }
  > {
    if (!Number.isInteger(owner.pid) || owner.pid <= 0 || !Number.isFinite(owner.startTime) || owner.startTime <= 0) {
      return { ok: false, code: "invalid_identity" };
    }
    return this.exclusive(() => this.acquireLocked(resource, host, owner));
  }

  private async acquireLocked(
    resource: string,
    host: string,
    owner: ProcessIdentity,
  ): Promise<
    | { ok: true; record: ResourceOwnerRecord }
    | { ok: false; code: "already_owned" | "invalid_identity"; currentOwner?: ResourceOwnerRecord }
  > {
    await this.load();
    const k = this.key(resource, host);
    const existing = this.records.get(k);
    if (existing) {
      const alive = await this.isRecordAlive(existing);
      if (alive) {
        return { ok: false, code: "already_owned", currentOwner: structuredClone(existing) };
      }
      // Dead or recycled PID -> stale record is evicted rather than adopted
      this.records.delete(k);
    }

    const record: ResourceOwnerRecord = {
      resource,
      host,
      owner: { pid: owner.pid, startTime: owner.startTime },
      token: randomUUID(),
      acquiredAt: this.clock().toISOString(),
    };
    this.records.set(k, record);
    await this.save();
    return { ok: true, record: structuredClone(record) };
  }

  async acquireBackend(host: string, owner: ProcessIdentity) {
    return this.acquire("backend", host, owner);
  }

  async verifyOwnership(
    resource: string,
    host: string,
    caller: ProcessIdentity,
    token: string,
  ): Promise<{ ok: boolean; reason?: "not_found" | "token_mismatch" | "pid_recycled" | "process_dead" }> {
    if (this.lockFile) { this.loaded = false; this.records.clear(); } // another process may have taken over
    await this.load();
    const rec = this.records.get(this.key(resource, host));
    if (!rec) return { ok: false, reason: "not_found" };
    if (rec.token !== token) return { ok: false, reason: "token_mismatch" };
    if (rec.owner.pid !== caller.pid || rec.owner.startTime !== caller.startTime) {
      return { ok: false, reason: "pid_recycled" };
    }
    const live = await this.inspectProcess(rec.owner.pid);
    if (!live.alive) return { ok: false, reason: "process_dead" };
    if (live.startTime !== rec.owner.startTime) return { ok: false, reason: "pid_recycled" };
    return { ok: true };
  }

  async release(resource: string, host: string, token: string): Promise<boolean> {
    return this.exclusive(() => this.releaseLocked(resource, host, token));
  }

  private async releaseLocked(resource: string, host: string, token: string): Promise<boolean> {
    await this.load();
    const k = this.key(resource, host);
    const rec = this.records.get(k);
    if (!rec || rec.token !== token) return false;
    this.records.delete(k);
    await this.save();
    return true;
  }
}
