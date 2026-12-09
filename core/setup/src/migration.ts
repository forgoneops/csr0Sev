// Read-only discovery, secret-scrubbed preview, and proposal-only import for CAESAR migration.
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export type MigrationSourceKind =
  | "claude-code"
  | "codex"
  | "hermes"
  | "ollama"
  | "opencode"
  | "markdown-folder";

export interface DetectedMigrationSource {
  id: string;
  kind: MigrationSourceKind;
  label: string;
  rootDir: string;
  detectedFiles: { skills: number; instructions: number; notes: number };
  exists: boolean;
}

export type MigrationItemCategory = "skill" | "note" | "instruction";

export interface MigrationPreviewItem {
  id: string;
  category: MigrationItemCategory;
  sourcePath: string;
  targetPath: string;
  title: string;
  bytes: number;
  redactedSecrets: number;
}

export interface MigrationTargets {
  proposeBrainNote?: (path: string, content: string, source: string) => Promise<void>;
  registerSkill?: (entry: { id: string; title: string; body: string; source: string }) => Promise<void>;
}

export interface MigrationApplyResult {
  imported: number;
  skipped: number;
  redactedSecrets: number;
  errors: string[];
}

export interface DiscoverMigrationOptions {
  homeDir?: string;
  extraFolders?: string[];
  maxFiles?: number;
  maxFileBytes?: number;
}

export interface PreviewMigrationOptions {
  maxFiles?: number;
  maxFileBytes?: number;
}

export interface ApplyMigrationOptions {
  allowedRoot?: string;
  maxFileBytes?: number;
}

export const DEFAULT_MAX_MIGRATION_FILES = 200;
export const DEFAULT_MAX_MIGRATION_FILE_BYTES = 256 * 1024;
const MAX_TRAVERSAL_DEPTH = 10;
const SKIPPED_DIRS = new Set([".git", "node_modules", ".cache", "dist", "build"]);

interface StandardSourceSpec {
  id: string;
  kind: Exclude<MigrationSourceKind, "markdown-folder">;
  label: string;
  relParts: string[];
}

const STANDARD_SOURCES: readonly StandardSourceSpec[] = [
  { id: "claude-code", kind: "claude-code", label: "Claude Code", relParts: [".claude"] },
  { id: "codex", kind: "codex", label: "Codex", relParts: [".codex"] },
  { id: "hermes", kind: "hermes", label: "Hermes", relParts: [".hermes"] },
  { id: "ollama", kind: "ollama", label: "Ollama", relParts: [".ollama"] },
  { id: "opencode", kind: "opencode", label: "OpenCode", relParts: [".config", "opencode"] },
];

interface SecretPattern {
  regex: RegExp;
  replacement: string;
}

const SECRET_PATTERNS: readonly SecretPattern[] = [
  {
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
  },
  {
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
  },
  {
    regex: /\bsk-[A-Za-z0-9_-]{12,}\b/g,
    replacement: "[REDACTED_SECRET]",
  },
  {
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g,
    replacement: "[REDACTED_SECRET]",
  },
  {
    regex: /\bAIza[0-9A-Za-z_-]{16,}\b/g,
    replacement: "[REDACTED_SECRET]",
  },
  {
    regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/g,
    replacement: "Bearer [REDACTED_SECRET]",
  },
];

export function redactSecrets(text: string): { content: string; count: number } {
  let content = text;
  let count = 0;
  for (const pattern of SECRET_PATTERNS) {
    content = content.replace(pattern.regex, () => {
      count += 1;
      return pattern.replacement;
    });
  }
  return { content, count };
}

function isWithinRoot(canonicalRoot: string, candidateRealPath: string): boolean {
  if (candidateRealPath === canonicalRoot) return true;
  const prefix = canonicalRoot.endsWith(sep) ? canonicalRoot : `${canonicalRoot}${sep}`;
  return candidateRealPath.startsWith(prefix);
}

function classifyMarkdownFile(fileName: string): MigrationItemCategory | null {
  if (!/\.md$/i.test(fileName)) return null;
  if (/^skill\.md$/i.test(fileName)) return "skill";
  if (/^(agents|claude|soul)\.md$/i.test(fileName)) return "instruction";
  return "note";
}

function toPosixRelative(rootDir: string, fullPath: string): string {
  const rel = relative(rootDir, fullPath).split(sep).filter(Boolean);
  return rel.filter((seg) => seg !== "." && seg !== "..").join("/");
}

function slugifySegment(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}

function buildTargetPath(category: MigrationItemCategory, relPosix: string): string {
  if (category === "skill") {
    const dir = dirname(relPosix);
    const parent = dir && dir !== "." ? basename(dir) : "root";
    const slug = slugifySegment(parent);
    return `skills/imported/${slug}/SKILL.md`;
  }
  if (category === "instruction") {
    return `brain/imported/instructions/${relPosix}`;
  }
  return `brain/imported/notes/${relPosix}`;
}

function extractTitle(content: string, category: MigrationItemCategory, relPosix: string): string {
  const heading = content.match(/^#\s+(.+)$/m);
  if (heading && heading[1]) {
    const cleaned = heading[1].replace(/\s+#+\s*$/, "").trim();
    if (cleaned.length > 0) return cleaned.slice(0, 120);
  }
  if (category === "skill") {
    const dir = dirname(relPosix);
    if (dir && dir !== ".") return basename(dir);
    return "Imported Skill";
  }
  return basename(relPosix).replace(/\.md$/i, "");
}

function makeItemId(category: MigrationItemCategory, relPosix: string): string {
  const digest = createHash("sha256").update(`${category}:${relPosix}`).digest("hex").slice(0, 12);
  return `mig-${digest}`;
}

interface ScannedFile {
  category: MigrationItemCategory;
  sourcePath: string;
  relPosix: string;
  bytes: number;
}

async function resolveRootDirectory(rootDir: string): Promise<{ exists: boolean; canonicalRoot: string | null }> {
  try {
    const st = await stat(rootDir);
    if (!st.isDirectory()) return { exists: false, canonicalRoot: null };
    const canonicalRoot = await realpath(rootDir);
    return { exists: true, canonicalRoot };
  } catch {
    return { exists: false, canonicalRoot: null };
  }
}

async function scanDirectoryConfined(
  rootDir: string,
  maxFiles: number,
  maxFileBytes: number,
): Promise<{ exists: boolean; files: ScannedFile[] }> {
  const resolvedRoot = resolve(rootDir);
  const { exists, canonicalRoot } = await resolveRootDirectory(resolvedRoot);
  if (!exists || !canonicalRoot) return { exists: false, files: [] };

  const files: ScannedFile[] = [];
  const visitedDirs = new Set<string>([canonicalRoot]);

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (depth > MAX_TRAVERSAL_DEPTH || files.length >= maxFiles) return;
    let entries: string[];
    try {
      entries = (await readdir(currentDir)).sort();
    } catch {
      return;
    }

    for (const entryName of entries) {
      if (files.length >= maxFiles) return;
      const entryPath = join(currentDir, entryName);
      let lst;
      try {
        lst = await lstat(entryPath);
      } catch {
        continue;
      }

      if (lst.isSymbolicLink()) {
        let targetReal: string;
        try {
          targetReal = await realpath(entryPath);
        } catch {
          continue;
        }
        if (!isWithinRoot(canonicalRoot!, targetReal)) continue;

        let targetStat;
        try {
          targetStat = await stat(targetReal);
        } catch {
          continue;
        }

        if (targetStat.isDirectory()) {
          if (SKIPPED_DIRS.has(entryName) || visitedDirs.has(targetReal)) continue;
          visitedDirs.add(targetReal);
          await walk(entryPath, depth + 1);
          continue;
        }
        if (!targetStat.isFile()) continue;
        if (targetStat.size > maxFileBytes) continue;
        const category = classifyMarkdownFile(entryName);
        if (!category) continue;
        files.push({
          category,
          sourcePath: entryPath,
          relPosix: toPosixRelative(resolvedRoot, entryPath),
          bytes: targetStat.size,
        });
        continue;
      }

      if (lst.isDirectory()) {
        if (SKIPPED_DIRS.has(entryName)) continue;
        let dirReal: string;
        try {
          dirReal = await realpath(entryPath);
        } catch {
          continue;
        }
        if (!isWithinRoot(canonicalRoot!, dirReal) || visitedDirs.has(dirReal)) continue;
        visitedDirs.add(dirReal);
        await walk(entryPath, depth + 1);
        continue;
      }

      if (!lst.isFile()) continue;
      if (lst.size > maxFileBytes) continue;
      const category = classifyMarkdownFile(entryName);
      if (!category) continue;
      files.push({
        category,
        sourcePath: entryPath,
        relPosix: toPosixRelative(resolvedRoot, entryPath),
        bytes: lst.size,
      });
    }
  }

  await walk(resolvedRoot, 0);
  return { exists: true, files };
}

function clampCap(value: number | undefined, fallback: number, hardMax: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.floor(value), hardMax);
}

export async function discoverMigrationSources(
  opts: DiscoverMigrationOptions = {},
): Promise<DetectedMigrationSource[]> {
  const home = resolve(opts.homeDir ?? homedir());
  const maxFiles = clampCap(opts.maxFiles, DEFAULT_MAX_MIGRATION_FILES, 1000);
  const maxFileBytes = clampCap(opts.maxFileBytes, DEFAULT_MAX_MIGRATION_FILE_BYTES, 1024 * 1024);

  const sources: DetectedMigrationSource[] = [];

  for (const spec of STANDARD_SOURCES) {
    const rootDir = join(home, ...spec.relParts);
    const { exists, files } = await scanDirectoryConfined(rootDir, maxFiles, maxFileBytes);
    const detectedFiles = { skills: 0, instructions: 0, notes: 0 };
    for (const file of files) {
      if (file.category === "skill") detectedFiles.skills += 1;
      else if (file.category === "instruction") detectedFiles.instructions += 1;
      else detectedFiles.notes += 1;
    }
    sources.push({
      id: spec.id,
      kind: spec.kind,
      label: spec.label,
      rootDir,
      detectedFiles,
      exists,
    });
  }

  const seenExtra = new Set<string>();
  let extraIndex = 0;
  for (const rawFolder of opts.extraFolders ?? []) {
    if (typeof rawFolder !== "string" || !rawFolder.trim()) continue;
    const rootDir = resolve(rawFolder);
    if (seenExtra.has(rootDir)) continue;
    seenExtra.add(rootDir);
    extraIndex += 1;
    const { exists, files } = await scanDirectoryConfined(rootDir, maxFiles, maxFileBytes);
    const detectedFiles = { skills: 0, instructions: 0, notes: 0 };
    for (const file of files) {
      if (file.category === "skill") detectedFiles.skills += 1;
      else if (file.category === "instruction") detectedFiles.instructions += 1;
      else detectedFiles.notes += 1;
    }
    const folderLabel = basename(rootDir) || rootDir;
    sources.push({
      id: `markdown-folder-${extraIndex}`,
      kind: "markdown-folder",
      label: `Markdown folder (${folderLabel})`,
      rootDir,
      detectedFiles,
      exists,
    });
  }

  return sources;
}

export async function previewMigration(
  sourceRoot: string,
  opts: PreviewMigrationOptions = {},
): Promise<MigrationPreviewItem[]> {
  const maxFiles = clampCap(opts.maxFiles, DEFAULT_MAX_MIGRATION_FILES, 1000);
  const maxFileBytes = clampCap(opts.maxFileBytes, DEFAULT_MAX_MIGRATION_FILE_BYTES, 1024 * 1024);
  const { exists, files } = await scanDirectoryConfined(sourceRoot, maxFiles, maxFileBytes);
  if (!exists) return [];

  const items: MigrationPreviewItem[] = [];
  for (const file of files) {
    let raw: string;
    try {
      raw = await readFile(file.sourcePath, "utf8");
    } catch {
      continue;
    }
    const { content, count } = redactSecrets(raw);
    items.push({
      id: makeItemId(file.category, file.relPosix),
      category: file.category,
      sourcePath: file.sourcePath,
      targetPath: buildTargetPath(file.category, file.relPosix),
      title: extractTitle(content, file.category, file.relPosix),
      bytes: file.bytes,
      redactedSecrets: count,
    });
  }

  return items;
}

export async function applyMigration(
  items: MigrationPreviewItem[],
  targets: MigrationTargets,
  opts: ApplyMigrationOptions = {},
): Promise<MigrationApplyResult> {
  const maxFileBytes = clampCap(opts.maxFileBytes, DEFAULT_MAX_MIGRATION_FILE_BYTES, 1024 * 1024);
  const canonicalAllowedRoot = opts.allowedRoot
    ? (await resolveRootDirectory(resolve(opts.allowedRoot))).canonicalRoot
    : null;

  let imported = 0;
  let skipped = 0;
  let redactedSecrets = 0;
  const errors: string[] = [];

  for (const item of items) {
    try {
      if (canonicalAllowedRoot) {
        const realSource = await realpath(item.sourcePath);
        if (!isWithinRoot(canonicalAllowedRoot, realSource)) {
          skipped += 1;
          errors.push(`Refused symlink outside root: ${item.sourcePath}`);
          continue;
        }
      }

      const fileStat = await stat(item.sourcePath);
      if (!fileStat.isFile() || fileStat.size > maxFileBytes) {
        skipped += 1;
        errors.push(`Skipped unreadable or oversized file: ${item.sourcePath}`);
        continue;
      }

      const raw = await readFile(item.sourcePath, "utf8");
      const redacted = redactSecrets(raw);

      if (item.category === "skill") {
        if (!targets.registerSkill) {
          skipped += 1;
          continue;
        }
        await targets.registerSkill({
          id: item.id,
          title: item.title,
          body: redacted.content,
          source: item.sourcePath,
        });
        imported += 1;
        redactedSecrets += redacted.count;
      } else {
        if (!targets.proposeBrainNote) {
          skipped += 1;
          continue;
        }
        await targets.proposeBrainNote(item.targetPath, redacted.content, item.sourcePath);
        imported += 1;
        redactedSecrets += redacted.count;
      }
    } catch (err: unknown) {
      skipped += 1;
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`Failed to import ${item.sourcePath}: ${message}`);
    }
  }

  return { imported, skipped, redactedSecrets, errors };
}
