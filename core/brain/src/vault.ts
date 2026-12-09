// Slice 3 Brain: one plain-Markdown vault every agent shares.
// Owner notes are the owner's; agents read and propose, or write signed notes in their own folder,
// Daily/ and Inbox/. Nothing is ever a database; the index is rebuildable from the files.
import { chmod, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomBytes, createHash, createHmac, randomUUID } from "node:crypto";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

export type Clock = () => Date;
export type BrainErrorCode =
  | "invalid_path" | "invalid_request" | "not_found" | "denied" | "owner_note"
  | "credential_in_note" | "policy_unreadable" | "conflict" | "storage_failed";

export class BrainError extends Error {
  constructor(readonly code: BrainErrorCode, readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "BrainError";
  }
}

export type NoteMeta = {
  path: string; title: string; hash: string; size: number; mtime: string; tags: string[]; links: string[];
};
export type Note = NoteMeta & { content: string };
export type Link = { from: string; to: string };

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
export const hmac = (key: string, text: string) => createHmac("sha256", key).update(text, "utf8").digest("hex");

// Key-like strings never leave the vault through a commit or a sync copy (B-037).
const CREDENTIAL_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bxox[abps]-[A-Za-z0-9-]{10,}\b/,
  /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\./,
];
/** Returns the matched pattern's kind, or null. Used by every commit and every sync copy. */
export function looksLikeCredential(text: string): string | null {
  for (const re of CREDENTIAL_PATTERNS) if (re.test(text)) return String(re);
  return null;
}

const WIKILINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
export function parseLinks(content: string): string[] {
  const found = new Set<string>();
  for (const m of content.matchAll(WIKILINK)) {
    const target = m[1]!.trim();
    if (target && !/^[a-z]+:\/\//i.test(target)) found.add(target);
  }
  return [...found];
}
export function parseTags(content: string): string[] {
  const tags = new Set<string>();
  for (const m of content.matchAll(/(?:^|\s)#([\p{L}\d][\p{L}\d/_-]*)/gu)) tags.add(m[1]!);
  for (const m of content.matchAll(/^tags:\s*\[(.*)\]\s*$/gm)) {
    for (const t of m[1]!.split(",")) if (t.trim()) tags.add(t.trim().replace(/^["']|["']$/g, ""));
  }
  return [...tags];
}
const titleOf = (path: string, content: string) =>
  content.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");

const POSIX = (p: string) => p.split(sep).join("/");
/** Vault-relative note path: no absolute paths, no `..`, no dot-folders, always .md. */
export function notePath(input: string): string {
  if (typeof input !== "string" || !input.trim()) throw new BrainError("invalid_path", "empty");
  const raw = input.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!raw.endsWith(".md") || raw.length > 512) throw new BrainError("invalid_path", input);
  if (raw.split("/").some(part => part === ".." || part === ".")) throw new BrainError("invalid_path", input);
  const norm = POSIX(relative("/", resolve("/", raw)));
  if (norm.startsWith("..") || norm.startsWith(".") || norm.includes("/../") || norm === "..") throw new BrainError("invalid_path", input);
  if (norm.split("/").some(part => part === "" || part === "." || part === ".." || part.startsWith("."))) throw new BrainError("invalid_path", input);
  return norm;
}

type FrontMatter = { agent: string; signature: string } | null;
export function readSignature(content: string): FrontMatter {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) return null;
  const agent = m[1]!.match(/^agent:\s*(.+)$/m)?.[1]?.trim();
  const signature = m[1]!.match(/^signature:\s*([0-9a-f]{64})$/m)?.[1];
  return agent && signature ? { agent, signature } : null;
}
export function bodyOf(content: string): string {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  return m ? content.slice(m[0].length) : content;
}
export function signBody(body: string, agent: string, key: string): string {
  return `---\nagent: ${agent}\nsignature: ${hmac(key, body)}\n---\n${body}`;
}
export function verifySigned(content: string, key: string): { ok: boolean; agent: string | null } {
  const sig = readSignature(content);
  if (!sig) return { ok: false, agent: null };
  return { ok: hmac(key, bodyOf(content)) === sig.signature, agent: sig.agent };
}

type Index = { version: 1; notes: Record<string, Omit<NoteMeta, "content">> };
type Commit = { writer: string; note: string; hash: string; at: string };

export type BrainOptions = {
  root: string;
  clock?: Clock;
  /** Called after every successful write; the default appends to .brain/commits.jsonl. */
  onCommit?: (commit: Commit) => Promise<void> | void;
};

const MAX_NOTE_BYTES = 2 * 1024 * 1024;

export class BrainVault {
  readonly root: string;
  readonly clock: Clock;
  private ready: Promise<void> | null = null;
  private mutex: Promise<unknown> = Promise.resolve();
  private keyCache: string | null = null;
  private indexCache: Index | null = null;

  constructor(options: BrainOptions) {
    this.root = resolve(options.root);
    this.clock = options.clock ?? (() => new Date());
    this.onCommit = options.onCommit;
  }
  private onCommit?: BrainOptions["onCommit"];

  /** Creates the folders and the key once; safe to call on every request. */
  init(): Promise<void> {
    this.ready ??= (async () => {
      await mkdir(join(this.root, "notes"), { recursive: true });
      await mkdir(join(this.root, "Daily"), { recursive: true });
      await mkdir(join(this.root, "Inbox"), { recursive: true });
      await mkdir(join(this.root, "agents"), { recursive: true });
      await mkdir(join(this.root, ".brain"), { recursive: true });
      const keyFile = join(this.root, ".brain", "key");
      try { this.keyCache = (await readFile(keyFile, "utf8")).trim(); }
      catch (e: any) {
        if (e?.code !== "ENOENT") throw new BrainError("storage_failed", keyFile);
        const created = randomBytes(32).toString("hex");
        const h = await open(keyFile, "wx", 0o600);
        await h.writeFile(created); await h.close(); await chmod(keyFile, 0o600);
        this.keyCache = created;
      }
    })();
    return this.ready;
  }
  async key(): Promise<string> { await this.init(); return this.keyCache!; }

  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const prior = this.mutex; let release!: () => void;
    this.mutex = new Promise<void>(r => (release = r));
    return prior.then(fn).finally(release) as Promise<T>;
  }
  abs(rel: string): string { return join(this.root, notePath(rel)); }

  private async readIndex(): Promise<Index> {
    if (this.indexCache) return this.indexCache;
    let next: Index = { version: 1, notes: {} };
    try {
      const raw = JSON.parse(await readFile(join(this.root, ".brain", "index.json"), "utf8"));
      if (raw?.version === 1 && raw.notes && typeof raw.notes === "object") next = raw;
    } catch { /* missing or broken index: rebuild lazily from files */ }
    this.indexCache = next;
    return next;
  }
  private async saveIndex(index: Index): Promise<void> {
    this.indexCache = index;
    const file = join(this.root, ".brain", "index.json");
    const temp = `${file}.tmp-${randomUUID()}`;
    await writeFile(temp, JSON.stringify(index));
    await rename(temp, file);
  }

  /** Walks the vault for notes, skipping .brain, .git and hidden folders. */
  private async walk(dir = this.root, out: string[] = []): Promise<string[]> {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch (e: any) { if (e?.code === "ENOENT") return out; throw e; }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) await this.walk(abs, out);
      else if (entry.isFile() && extname(entry.name) === ".md") out.push(POSIX(relative(this.root, abs)));
    }
    return out;
  }

  async list(options: { dir?: string; q?: string } = {}): Promise<NoteMeta[]> {
    await this.init();
    const index = await this.readIndex();
    const q = options.q?.trim().toLowerCase();
    const dir = options.dir ? POSIX(options.dir).replace(/\/+$/, "") : null;
    return Object.values(index.notes)
      .filter(n => (!dir || n.path.startsWith(dir + "/")) && (!q || n.title.toLowerCase().includes(q) || n.path.toLowerCase().includes(q)))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async read(rel: string): Promise<Note | null> {
    await this.init();
    const path = notePath(rel);
    let content: string;
    try { content = await readFile(join(this.root, path), "utf8"); }
    catch (e: any) { if (e?.code === "ENOENT") return null; throw new BrainError("storage_failed", path); }
    const info = await stat(join(this.root, path));
    return {
      path, content, hash: sha256(content), size: info.size, mtime: info.mtime.toISOString(),
      title: titleOf(path, content), tags: parseTags(content), links: parseLinks(content),
    };
  }

  /** Writes one note atomically, refuses credential-like content, records one commit per writer. */
  async write(rel: string, content: string, options: { writer: string; sign?: boolean } = { writer: "owner" }): Promise<{ path: string; hash: string }> {
    await this.init();
    const path = notePath(rel);
    if (Buffer.byteLength(content, "utf8") > MAX_NOTE_BYTES) throw new BrainError("invalid_request", "note_too_large");
    const body = options.sign ? bodyOf(content) : content;
    const pattern = looksLikeCredential(body);
    if (pattern) throw new BrainError("credential_in_note", path);
    const final = options.sign ? signBody(body, options.writer, await this.key()) : content;
    return this.lock(async () => {
      const abs = join(this.root, path);
      await mkdir(dirname(abs), { recursive: true });
      const temp = `${abs}.tmp-${randomUUID()}`;
      try {
        const h = await open(temp, "wx", 0o600);
        await h.writeFile(final); await h.sync(); await h.close();
        await rename(temp, abs);
      } catch (e) {
        await rm(temp, { force: true }).catch(() => {});
        throw new BrainError("storage_failed", path);
      }
      const index = await this.readIndex();
      const info = await stat(abs);
      index.notes[path] = {
        path, title: titleOf(path, final), hash: sha256(final), size: info.size,
        mtime: info.mtime.toISOString(), tags: parseTags(final), links: parseLinks(final),
      };
      await this.saveIndex(index);
      const commit = { writer: options.writer, note: path, hash: index.notes[path]!.hash, at: this.clock().toISOString() };
      await this.recordCommit(commit);
      return { path, hash: commit.hash };
    });
  }

  private async recordCommit(commit: Commit): Promise<void> {
    if (this.onCommit) { await this.onCommit(commit); return; }
    await writeFile(join(this.root, ".brain", "commits.jsonl"), JSON.stringify(commit) + "\n", { flag: "a" });
  }
  async commits(): Promise<Commit[]> {
    await this.init();
    try {
      return (await readFile(join(this.root, ".brain", "commits.jsonl"), "utf8"))
        .split("\n").filter(Boolean).map(line => JSON.parse(line) as Commit);
    } catch (e: any) { if (e?.code === "ENOENT") return []; throw new BrainError("storage_failed", "commits"); }
  }

  /** Deletes the index and rebuilds it from the files; the result is identical by design. */
  async rebuildIndex(): Promise<NoteMeta[]> {
    await this.init();
    return this.lock(async () => {
      await rm(join(this.root, ".brain", "index.json"), { force: true }).catch(() => {});
      this.indexCache = { version: 1, notes: {} };
      const index: Index = { version: 1, notes: {} };
      for (const path of await this.walk()) {
        const content = await readFile(join(this.root, path), "utf8");
        const info = await stat(join(this.root, path));
        index.notes[path] = {
          path, title: titleOf(path, content), hash: sha256(content), size: info.size,
          mtime: info.mtime.toISOString(), tags: parseTags(content), links: parseLinks(content),
        };
      }
      await this.saveIndex(index);
      return Object.values(index.notes).sort((a, b) => a.path.localeCompare(b.path));
    });
  }

  async search(q: string): Promise<NoteMeta[]> {
    await this.init();
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    const hits: NoteMeta[] = [];
    for (const meta of Object.values((await this.readIndex()).notes)) {
      if (meta.title.toLowerCase().includes(needle) || meta.path.toLowerCase().includes(needle)) { hits.push(meta); continue; }
      const note = await this.read(meta.path);
      if (note?.content.toLowerCase().includes(needle)) hits.push(meta);
    }
    return hits.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Resolves a wikilink target to a note path: exact path, with .md, or unique basename. */
  private resolveTarget(target: string, notes: NoteMeta[], from: string): string | null {
    const wanted = target.replace(/^\/+/, "").toLowerCase();
    const candidates = [wanted, `${wanted}.md`];
    const exact = notes.find(n => candidates.includes(n.path.toLowerCase()));
    if (exact) return exact.path;
    const byName = notes.filter(n => n.path.slice(n.path.lastIndexOf("/") + 1).replace(/\.md$/, "").toLowerCase() === wanted);
    if (byName.length === 1) return byName[0]!.path;
    const near = byName.find(n => n.path.slice(0, n.path.lastIndexOf("/")) === from.slice(0, from.lastIndexOf("/")));
    return near?.path ?? null;
  }

  async links(rel: string): Promise<Link[]> {
    const notes = await this.list();
    const note = await this.read(rel);
    if (!note) throw new BrainError("not_found", rel);
    return note.links.map(target => ({ from: note.path, to: this.resolveTarget(target, notes, note.path) }))
      .filter((l): l is Link => Boolean(l.to));
  }

  async backlinks(rel: string): Promise<Link[]> {
    const notes = await this.list();
    const note = await this.read(rel);
    if (!note) throw new BrainError("not_found", rel);
    const out: Link[] = [];
    for (const meta of notes) {
      if (meta.path === note.path) continue;
      for (const target of meta.links) if (this.resolveTarget(target, notes, meta.path) === note.path) out.push({ from: meta.path, to: note.path });
    }
    return out;
  }

  /** The memory map: nodes are notes, edges are real [[links]] that resolve to a note. */
  async graph(): Promise<{ nodes: { id: string; title: string }[]; edges: Link[] }> {
    const notes = await this.list();
    const nodes = notes.map(n => ({ id: n.path, title: n.title }));
    const edges: Link[] = [];
    for (const meta of notes) {
      for (const target of meta.links) {
        const to = this.resolveTarget(target, notes, meta.path);
        if (to) edges.push({ from: meta.path, to });
      }
    }
    return { nodes, edges };
  }

  /** Daily/YYYY-MM-DD.md, created from a heading when missing. */
  async daily(date: Date | string, options: { writer?: string; append?: string } = {}): Promise<{ path: string; created: boolean }> {
    await this.init();
    const day = typeof date === "string" ? date : date.toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new BrainError("invalid_request", "date");
    const path = `Daily/${day}.md`;
    const existing = await this.read(path);
    if (options.append) {
      await this.write(path, (existing?.content ?? `# ${day}\n`) + (existing ? "\n" : "") + options.append, { writer: options.writer ?? "owner", sign: Boolean(options.writer && options.writer !== "owner") });
      return { path, created: !existing };
    }
    if (existing) return { path, created: false };
    await this.write(path, `# ${day}\n`, { writer: "owner" });
    return { path, created: true };
  }

  /** Agents drop knowledge into Inbox/ as signed notes; the owner files them later. */
  async drop(name: string, content: string, agent: string): Promise<{ path: string }> {
    await this.init();
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "note";
    let path = `Inbox/${slug}.md`, suffix = 1;
    while (await this.read(path)) path = `Inbox/${slug}-${++suffix}.md`;
    await this.write(path, content, { writer: agent, sign: true });
    return { path };
  }
}
