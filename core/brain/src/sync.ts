// B-038..B-040: the source of truth is a role the owner places, never a host in the build.
// Offline writes queue and flush once on return (hash dedupe); sync only adds, and a clash keeps
// both versions as content-addressed conflict copies. Nothing is overwritten or deleted.
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { BrainError, looksLikeCredential, sha256, type BrainVault, type Clock } from "./vault.ts";

export type SyncRole = "source" | "peer";
export type SyncSettings = { role: SyncRole; device: string; peerRoot: string | null };
export type SyncRoot = { root: string; device: string };
export type SyncReport = {
  ok: boolean;
  copied: { path: string; from: string; to: string }[];
  conflicts: { path: string; kept: [string, string] }[];
  blocked: { path: string; reason: string }[];
};

const isNote = (p: string) => extname(p) === ".md";
const POSIX = (p: string) => p.split("\\").join("/");

async function walkNotes(root: string, dir = root, out: string[] = []): Promise<string[]> {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (e: any) { if (e?.code === "ENOENT") return out; throw e; }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) await walkNotes(root, abs, out);
    else if (entry.isFile() && isNote(entry.name)) out.push(POSIX(relative(root, abs)));
  }
  return out;
}

const conflictName = (path: string, hash: string) => {
  const stem = path.slice(0, path.length - 3);
  const dir = stem.slice(0, stem.lastIndexOf("/") + 1);
  const base = stem.slice(stem.lastIndexOf("/") + 1);
  return `${dir}${base} (conflict ${hash.slice(0, 8)}).md`;
};

async function readMaybe(root: string, path: string): Promise<string | null> {
  try { return await readFile(join(root, path), "utf8"); }
  catch (e: any) { if (e?.code === "ENOENT") return null; throw e; }
}
async function writeAtomic(root: string, path: string, content: string) {
  const abs = join(root, path);
  await mkdir(dirname(abs), { recursive: true });
  const temp = `${abs}.tmp-${randomUUID()}`;
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, abs);
}

/** Copies one note from `from` to `to`, refusing credential-like content. */
async function deliver(from: SyncRoot, to: SyncRoot, path: string, report: SyncReport): Promise<void> {
  const content = await readMaybe(from.root, path);
  if (content === null) return;
  const reason = looksLikeCredential(content);
  if (reason) { report.blocked.push({ path, reason }); return; }
  const target = await readMaybe(to.root, path);
  if (target !== null) return; // never overwrite an existing note
  await writeAtomic(to.root, path, content);
  report.copied.push({ path, from: from.device, to: to.device });
}

/** Both directions, one pass: adds missing notes, keeps both versions of a clash. */
export async function syncAdditive(a: SyncRoot, b: SyncRoot): Promise<SyncReport> {
  if (a.root === b.root) throw new BrainError("invalid_request", "same_root");
  const report: SyncReport = { ok: true, copied: [], conflicts: [], blocked: [] };
  const paths = [...new Set([...(await walkNotes(a.root)), ...(await walkNotes(b.root))])].sort();
  for (const path of paths) {
    const left = await readMaybe(a.root, path);
    const right = await readMaybe(b.root, path);
    if (left === null) { await deliver(b, a, path, report); continue; }
    if (right === null) { await deliver(a, b, path, report); continue; }
    const leftHash = sha256(left), rightHash = sha256(right);
    if (leftHash === rightHash) continue;
    let created = false;
    // Both roots receive both immutable variants in the same pass. This makes the conflict
    // visible locally on either device and leaves a repeat pass idempotent.
    const variants = [
      { from: a, content: left, hash: leftHash },
      { from: b, content: right, hash: rightHash },
    ] as const;
    const destinations = [a, b] as const;
    for (const variant of variants) {
      const reason = looksLikeCredential(variant.content);
      if (reason) {
        report.blocked.push({ path, reason });
        continue;
      }
      const name = conflictName(path, variant.hash);
      for (const to of destinations) {
        if ((await readMaybe(to.root, name)) !== null) continue;
        await writeAtomic(to.root, name, variant.content);
        report.copied.push({ path: name, from: variant.from.device, to: to.device });
        created = true;
      }
    }
    if (created) report.conflicts.push({ path, kept: [leftHash, rightHash] });
  }
  report.ok = report.blocked.length === 0;
  return report;
}

// --- offline queue --------------------------------------------------------
export type QueuedWrite = { id: string; path: string; content: string; hash: string; agent: string; at: string };

/** Writes made while the source is unreachable wait here and flush exactly once. */
export class WriteQueue {
  readonly vault: BrainVault;
  readonly clock: Clock;
  constructor(vault: BrainVault, clock?: Clock) { this.vault = vault; this.clock = clock ?? vault.clock; }
  private file() { return join(this.vault.root, ".brain", "queue.json"); }
  private async load(): Promise<QueuedWrite[]> {
    try {
      const raw = JSON.parse(await readFile(this.file(), "utf8"));
      return Array.isArray(raw?.writes) ? raw.writes as QueuedWrite[] : [];
    } catch (e: any) { if (e?.code === "ENOENT") return []; throw new BrainError("storage_failed", "queue.json"); }
  }
  private async save(writes: QueuedWrite[]) {
    const temp = `${this.file()}.tmp-${randomUUID()}`;
    await writeFile(temp, JSON.stringify({ writes }), { mode: 0o600 });
    await rename(temp, this.file());
  }
  async status(): Promise<{ pending: number; writes: Omit<QueuedWrite, "content">[] }> {
    const writes = await this.load();
    return { pending: writes.length, writes: writes.map(({ content: _content, ...w }) => w) };
  }
  async queue(path: string, content: string, agent = "owner"): Promise<QueuedWrite> {
    const write: QueuedWrite = { id: randomUUID(), path, content, hash: sha256(content), agent, at: this.clock().toISOString() };
    const writes = await this.load();
    await this.save([...writes.filter(w => w.path !== path), write]);
    return write;
  }
  /** Applies queued writes once; an already-present identical note is dropped as a duplicate. */
  async flush(): Promise<{ applied: number; duplicates: number }> {
    const writes = await this.load();
    let applied = 0, duplicates = 0;
    const remaining: QueuedWrite[] = [];
    for (const write of writes) {
      const current = await this.vault.read(write.path).catch(() => null);
      if (current && current.hash === write.hash) { duplicates++; continue; }
      try {
        await this.vault.write(write.path, write.content, { writer: write.agent });
        applied++;
      } catch { remaining.push(write); }
    }
    await this.save(remaining);
    return { applied, duplicates };
  }
}

/** Role + peer settings and the one entry point the UI and the sync button use. */
export class BrainSync {
  readonly vault: BrainVault;
  readonly clock: Clock;
  constructor(vault: BrainVault, clock?: Clock) { this.vault = vault; this.clock = clock ?? vault.clock; }
  private file() { return join(this.vault.root, ".brain", "sync.json"); }
  private async load(): Promise<SyncSettings> {
    try {
      const raw = JSON.parse(await readFile(this.file(), "utf8"));
      const role: SyncRole = raw?.role === "peer" ? "peer" : "source";
      return { role, device: typeof raw?.device === "string" ? raw.device : "this-device", peerRoot: typeof raw?.peerRoot === "string" ? raw.peerRoot : null };
    } catch { return { role: "source", device: "this-device", peerRoot: null }; }
  }
  async settings(): Promise<SyncSettings> { return this.load(); }
  async setSettings(patch: Partial<SyncSettings>): Promise<SyncSettings> {
    const current = await this.load();
    const next: SyncSettings = {
      role: patch.role === "peer" ? "peer" : patch.role === "source" ? "source" : current.role,
      device: typeof patch.device === "string" && patch.device.trim() ? patch.device.trim() : current.device,
      peerRoot: patch.peerRoot === null ? null : typeof patch.peerRoot === "string" ? patch.peerRoot : current.peerRoot,
    };
    const temp = `${this.file()}.tmp-${randomUUID()}`;
    await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
    await rename(temp, this.file());
    return next;
  }
  async run(): Promise<{ report: SyncReport | null; flushed: { applied: number; duplicates: number } | null; reason?: string }> {
    const settings = await this.load();
    const queue = new WriteQueue(this.vault, this.clock);
    if (!settings.peerRoot) return { report: null, flushed: await queue.flush(), reason: "no_peer" };
    const flushed = await queue.flush();
    const report = await syncAdditive({ root: this.vault.root, device: settings.device }, { root: settings.peerRoot, device: "peer" });
    return { report, flushed };
  }
  async status() {
    const settings = await this.load();
    return { ...settings, queue: (await new WriteQueue(this.vault, this.clock).status()).pending };
  }
}
