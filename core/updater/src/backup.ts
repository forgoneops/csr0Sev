import { chmod, lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { sha256 } from "./signing.ts";
import type { BackupArchive, BackupCategory, BackupEntry, BackupPreview } from "./types.ts";

export class BackupError extends Error {
  constructor(
    readonly code: "unsafe_archive_path" | "invalid_archive" | "checksum_mismatch",
    message: string,
  ) {
    super(message);
    this.name = "BackupError";
  }
}

/**
 * A-091: Rejects absolute paths, drive prefixes, null bytes, backslashes,
 * and `..` traversal segments before any archive entry is written to disk.
 */
export function assertSafeArchivePath(entryPath: string): string {
  if (
    typeof entryPath !== "string" ||
    !entryPath.trim() ||
    entryPath.includes("\0") ||
    entryPath.includes("\\") ||
    entryPath.startsWith("/") ||
    /^[A-Za-z]:/.test(entryPath)
  ) {
    throw new BackupError("unsafe_archive_path", `Refused unsafe archive path '${String(entryPath)}'.`);
  }
  const segments = entryPath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new BackupError("unsafe_archive_path", `Refused traversal or empty segment in archive path '${entryPath}'.`);
  }
  return entryPath;
}

function classifyPath(relPath: string): BackupCategory {
  if (relPath.startsWith("notes/")) return "notes";
  if (relPath.startsWith("memory/") || relPath.startsWith("brain/")) return "memory";
  if (relPath.startsWith("settings/") || relPath.endsWith("config.json") || relPath.endsWith("settings.json")) {
    return "settings";
  }
  return "runtime";
}

async function walkFiles(rootDir: string, currentDir = rootDir, out: string[] = []): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(currentDir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return out;
    throw err;
  }
  for (const name of entries.sort()) {
    const full = join(currentDir, name);
    const st = await lstat(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      await walkFiles(rootDir, full, out);
    } else if (st.isFile()) {
      out.push(relative(rootDir, full).split(sep).join("/"));
    }
  }
  return out;
}

async function assertNoSymlinkOnPath(root: string, rel: string): Promise<void> {
  let current = root;
  for (const seg of rel.split("/")) {
    current = join(current, seg);
    const st = await lstat(current).catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? null : Promise.reject(err)));
    if (!st) return;
    if (st.isSymbolicLink()) throw new BackupError("unsafe_archive_path", `Restore target '${rel}' passes through a symlink.`);
  }
}

export interface BackupManagerOptions {
  backupsDir: string;
  clock?: () => Date;
}

export class BackupManager {
  private readonly backupsDir: string;
  private readonly clock: () => Date;

  constructor(options: BackupManagerOptions) {
    this.backupsDir = resolve(options.backupsDir);
    this.clock = options.clock ?? (() => new Date());
  }

  archivePathFor(id: string): string {
    return join(this.backupsDir, `backup-${id}.json`);
  }

  async createBackup(
    sourceDir: string,
    opts: { label?: string; categories?: BackupCategory[] } = {},
  ): Promise<{ archivePath: string; archive: BackupArchive; preview: BackupPreview }> {
    const root = resolve(sourceDir);
    const relPaths = await walkFiles(root);
    const allowedCats = opts.categories ? new Set(opts.categories) : null;
    const entries: BackupEntry[] = [];

    for (const rel of relPaths) {
      const safeRel = assertSafeArchivePath(rel);
      const category = classifyPath(safeRel);
      if (allowedCats && !allowedCats.has(category)) continue;
      const abs = join(root, safeRel);
      const bytes = await readFile(abs);
      entries.push({
        path: safeRel,
        category,
        sha256: sha256(bytes),
        sizeBytes: bytes.length,
        content: bytes.toString("base64"),
        encoding: "base64",
        mode: (await lstat(abs)).mode & 0o777,
      });
    }

    const id = randomUUID();
    const archive: BackupArchive = {
      version: 1,
      id,
      label: opts.label ?? "manual",
      createdAt: this.clock().toISOString(),
      entries,
    };

    const archivePath = this.archivePathFor(id);
    await mkdir(this.backupsDir, { recursive: true });
    const tmp = `${archivePath}.tmp-${randomUUID()}`;
    let fh: Awaited<ReturnType<typeof open>> | undefined;
    try {
      fh = await open(tmp, "wx", 0o600);
      await fh.writeFile(JSON.stringify(archive, null, 2));
      await fh.sync();
      await fh.close();
      fh = undefined;
      await rename(tmp, archivePath);
    } catch (err) {
      try {
        await fh?.close();
      } catch {}
      try {
        await rm(tmp, { force: true });
      } catch {}
      throw err;
    }

    return { archivePath, archive, preview: this.buildPreview(archive) };
  }

  private buildPreview(archive: BackupArchive): BackupPreview {
    const categories: Record<BackupCategory, number> = { settings: 0, notes: 0, memory: 0, runtime: 0 };
    let totalBytes = 0;
    const entries = archive.entries.map((e) => {
      categories[e.category] = (categories[e.category] ?? 0) + 1;
      totalBytes += e.sizeBytes;
      return { path: e.path, category: e.category, sizeBytes: e.sizeBytes, sha256: e.sha256 };
    });
    return {
      id: archive.id,
      label: archive.label,
      createdAt: archive.createdAt,
      totalFiles: entries.length,
      totalBytes,
      categories,
      entries,
    };
  }

  private async loadAndValidateArchive(archivePath: string): Promise<BackupArchive> {
    const raw = await readFile(archivePath, "utf8");
    let parsed: Partial<BackupArchive>;
    try {
      parsed = JSON.parse(raw) as Partial<BackupArchive>;
    } catch {
      throw new BackupError("invalid_archive", "Backup archive is not valid JSON.");
    }
    if (parsed.version !== 1 || !Array.isArray(parsed.entries) || typeof parsed.id !== "string") {
      throw new BackupError("invalid_archive", "Unsupported or malformed backup archive.");
    }
    const seen = new Set<string>();
    for (const entry of parsed.entries) {
      assertSafeArchivePath(entry.path);
      if (typeof entry.content !== "string" || typeof entry.sha256 !== "string" || entry.encoding !== "base64" ||
          !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777) {
        throw new BackupError("invalid_archive", `Malformed entry for '${entry.path}'.`);
      }
      if (seen.has(entry.path)) throw new BackupError("invalid_archive", `Duplicate entry '${entry.path}'.`);
      seen.add(entry.path);
      if (sha256(Buffer.from(entry.content, "base64")) !== entry.sha256) {
        throw new BackupError("checksum_mismatch", `Archive entry '${entry.path}' failed checksum verification.`);
      }
    }
    return parsed as BackupArchive;
  }

  async previewBackup(archivePath: string): Promise<BackupPreview> {
    const archive = await this.loadAndValidateArchive(archivePath);
    return this.buildPreview(archive);
  }

  /**
   * A-091: Validates every entry path and checksum BEFORE writing anything
   * to targetDir; refuses unsafe paths cleanly with zero partial writes.
   */
  async restoreBackup(
    archivePath: string,
    targetDir: string,
    opts: { clearTarget?: boolean } = {},
  ): Promise<{ ok: true; restoredFiles: string[]; preview: BackupPreview }> {
    const archive = await this.loadAndValidateArchive(archivePath);
    const root = resolve(targetDir);

    // Double-check resolved containment for every entry before mutating disk
    const resolvedTargets: Array<{ abs: string; entry: BackupEntry }> = [];
    for (const entry of archive.entries) {
      const safeRel = assertSafeArchivePath(entry.path);
      const abs = resolve(root, safeRel);
      if (abs !== root && !abs.startsWith(root + sep)) {
        throw new BackupError("unsafe_archive_path", `Archive path '${entry.path}' escapes target directory.`);
      }
      resolvedTargets.push({ abs, entry });
    }

    if (opts.clearTarget) {
      await rm(root, { recursive: true, force: true });
    }
    await mkdir(root, { recursive: true });

    // A symlinked folder inside the target would carry writes outside it: refuse before writing anything.
    for (const { entry } of resolvedTargets) await assertNoSymlinkOnPath(root, entry.path);

    const restoredFiles: string[] = [];
    for (const { abs, entry } of resolvedTargets) {
      await mkdir(dirname(abs), { recursive: true });
      const tmp = `${abs}.restore-${randomUUID()}`;
      const fh = await open(tmp, "wx", 0o600);
      try { await fh.writeFile(Buffer.from(entry.content, "base64")); await fh.sync(); } finally { await fh.close(); }
      await chmod(tmp, entry.mode);
      await rename(tmp, abs);
      restoredFiles.push(entry.path);
    }

    return { ok: true, restoredFiles, preview: this.buildPreview(archive) };
  }
}
