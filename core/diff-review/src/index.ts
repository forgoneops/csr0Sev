import { lstat, readFile, readlink, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

export type DiffFileStatus = "modified" | "added" | "deleted" | "untracked";

export interface DiffFileSummary {
  path: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
}

export interface DiffFilePatch {
  path: string;
  status: DiffFileStatus;
  patch: string;
}

export interface DiffReviewServiceOptions {
  workspaceRoot: string;
}

export interface DiffReviewApiOptions {
  service: DiffReviewService;
  authorize: (request: Request) => boolean | Promise<boolean>;
}

export class DiffReviewError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = "DiffReviewError";
    this.code = code;
    this.status = status;
  }
}

const UNTRACKED_PREVIEW_CAP_BYTES = 64 * 1024;
const RESPONSE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface StatusEntry {
  x: string;
  y: string;
  path: string;
  status: DiffFileStatus;
}

function isInsideRoot(candidate: string, rootReal: string): boolean {
  return candidate === rootReal || candidate.startsWith(rootReal + sep);
}

function normalizeAndValidateRelativePath(relPath: string): { normalized: string; segments: string[] } {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new DiffReviewError("invalid_path", 400, "Path must be a non-empty relative string.");
  }
  if (relPath.includes("\0") || relPath.includes("\r") || relPath.includes("\n")) {
    throw new DiffReviewError("invalid_path", 400, "Path contains forbidden control characters.");
  }
  if (relPath.includes("\\")) {
    throw new DiffReviewError("invalid_path", 400, "Backslashes are not permitted in workspace paths.");
  }
  if (isAbsolute(relPath) || relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) {
    throw new DiffReviewError("invalid_path", 400, "Absolute paths are not permitted.");
  }

  const segments = relPath.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new DiffReviewError("invalid_path", 400, "Path traversal or empty segments are not permitted.");
    }
    if (seg === ".git") {
      throw new DiffReviewError("forbidden_path", 403, "Access to .git is not permitted.");
    }
  }

  return { normalized: segments.join("/"), segments };
}

function mapPorcelainStatus(x: string, y: string): DiffFileStatus {
  if (x === "?" && y === "?") return "untracked";
  if (x === "D" || y === "D") return "deleted";
  if (x === "A" || y === "A") return "added";
  return "modified";
}

function parsePorcelainZ(output: string): StatusEntry[] {
  const entries: StatusEntry[] = [];
  if (!output) return entries;
  const tokens = output.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    i += 1;
    if (!token || token.length < 4) continue;
    const x = token[0]!;
    const y = token[1]!;
    if (x === "!" && y === "!") continue;
    const filePath = token.slice(3);
    // For renames and copies in porcelain v1 -z, the original path follows as the next NUL token.
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      i += 1;
    }
    if (!filePath || filePath.startsWith(".git/") || filePath === ".git") continue;
    entries.push({
      x,
      y,
      path: filePath,
      status: mapPorcelainStatus(x, y),
    });
  }
  return entries;
}

function parseNumstatZ(output: string): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>();
  if (!output) return map;
  const tokens = output.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    i += 1;
    if (!token) continue;
    const parts = token.split("\t");
    if (parts.length < 3) continue;
    const addRaw = parts[0]!;
    const delRaw = parts[1]!;
    let filePath = parts.slice(2).join("\t");
    // For renames with -z, the path field is empty and the next two tokens are oldPath and newPath.
    if (filePath === "") {
      i += 1; // old path
      filePath = tokens[i] ?? "";
      i += 1; // new path
    }
    if (!filePath) continue;
    const additions = addRaw === "-" ? 0 : Number.parseInt(addRaw, 10) || 0;
    const deletions = delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0;
    const prev = map.get(filePath);
    if (prev) {
      prev.additions += additions;
      prev.deletions += deletions;
    } else {
      map.set(filePath, { additions, deletions });
    }
  }
  return map;
}

export class DiffReviewService {
  readonly workspaceRoot: string;

  constructor(options: DiffReviewServiceOptions) {
    if (!options?.workspaceRoot || typeof options.workspaceRoot !== "string") {
      throw new DiffReviewError("invalid_workspace", 400, "workspaceRoot must be a non-empty path.");
    }
    this.workspaceRoot = resolve(options.workspaceRoot);
  }

  private async runGit(args: string[]): Promise<GitResult> {
    const proc = Bun.spawn(["git", ...args], {
      cwd: this.workspaceRoot,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdout, stderr, exitCode };
  }

  private async hasHeadCommit(): Promise<boolean> {
    const res = await this.runGit(["rev-parse", "--verify", "HEAD"]);
    return res.exitCode === 0;
  }

  /**
   * Resolves a relative path strictly inside `workspaceRoot`.
   * Rejects `..`, absolute paths, NUL bytes, `.git`, and any symlink escaping `workspaceRoot`.
   */
  async resolveConfinedPath(relPath: string): Promise<{ relPath: string; absPath: string; rootReal: string }> {
    const { normalized, segments } = normalizeAndValidateRelativePath(relPath);

    let rootReal: string;
    try {
      rootReal = await realpath(this.workspaceRoot);
    } catch {
      throw new DiffReviewError("invalid_workspace", 500, "Workspace root does not exist.");
    }

    let current = rootReal;
    for (const seg of segments) {
      current = join(current, seg);
      if (!isInsideRoot(current, rootReal)) {
        throw new DiffReviewError("path_escape", 400, "Path escapes workspace root.");
      }
      try {
        const st = await lstat(current);
        if (st.isSymbolicLink()) {
          let resolvedTarget: string;
          try {
            resolvedTarget = await realpath(current);
          } catch {
            // Dangling symlink: resolve its raw target relative to parent to verify confinement.
            const rawTarget = await readlink(current);
            resolvedTarget = resolve(dirname(current), rawTarget);
          }
          if (!isInsideRoot(resolvedTarget, rootReal)) {
            throw new DiffReviewError("symlink_escape", 400, "Symlink escapes workspace root.");
          }
        }
      } catch (err: unknown) {
        if (err instanceof DiffReviewError) throw err;
        // Missing path component (e.g., deleted file) — stop lstat walk here; lexical check already enforced.
        break;
      }
    }

    const absPath = resolve(rootReal, normalized);
    if (!absPath.startsWith(rootReal + sep)) {
      throw new DiffReviewError("path_escape", 400, "Resolved path escapes workspace root.");
    }

    return { relPath: normalized, absPath, rootReal };
  }

  private async countUntrackedLines(relPath: string): Promise<number> {
    try {
      const { absPath } = await this.resolveConfinedPath(relPath);
      const st = await lstat(absPath);
      if (!st.isFile() || st.isSymbolicLink()) return 0;
      const bytes = await readFile(absPath);
      const sample = bytes.subarray(0, Math.min(bytes.length, 8192));
      if (sample.includes(0)) return 0; // Binary file
      if (bytes.length === 0) return 0;
      const text = bytes.toString("utf8");
      const lines = text.split(/\r?\n/);
      return text.endsWith("\n") ? lines.length - 1 : lines.length;
    } catch {
      return 0;
    }
  }

  async listChanges(): Promise<DiffFileSummary[]> {
    const statusRes = await this.runGit(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    if (statusRes.exitCode !== 0) {
      throw new DiffReviewError("git_error", 500, statusRes.stderr.trim() || "git status failed.");
    }

    const entries = parsePorcelainZ(statusRes.stdout);
    const hasHead = await this.hasHeadCommit();

    let stats: Map<string, { additions: number; deletions: number }>;
    if (hasHead) {
      const diffRes = await this.runGit(["diff", "HEAD", "--numstat", "-z"]);
      stats = diffRes.exitCode === 0 ? parseNumstatZ(diffRes.stdout) : new Map();
    } else {
      const [stagedRes, unstagedRes] = await Promise.all([
        this.runGit(["diff", "--cached", "--numstat", "-z"]),
        this.runGit(["diff", "--numstat", "-z"]),
      ]);
      stats = parseNumstatZ(stagedRes.exitCode === 0 ? stagedRes.stdout : "");
      if (unstagedRes.exitCode === 0) {
        for (const [k, v] of parseNumstatZ(unstagedRes.stdout)) {
          const prev = stats.get(k);
          if (prev) {
            prev.additions += v.additions;
            prev.deletions += v.deletions;
          } else {
            stats.set(k, v);
          }
        }
      }
    }

    const summaries: DiffFileSummary[] = [];
    for (const entry of entries) {
      if (entry.status === "untracked") {
        const additions = await this.countUntrackedLines(entry.path);
        summaries.push({
          path: entry.path,
          status: "untracked",
          additions,
          deletions: 0,
        });
      } else {
        const counts = stats.get(entry.path) ?? { additions: 0, deletions: 0 };
        summaries.push({
          path: entry.path,
          status: entry.status,
          additions: counts.additions,
          deletions: counts.deletions,
        });
      }
    }

    summaries.sort((a, b) => a.path.localeCompare(b.path));
    return summaries;
  }

  private async getSingleFileStatus(relPath: string): Promise<StatusEntry | null> {
    const res = await this.runGit(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", relPath]);
    if (res.exitCode !== 0) {
      throw new DiffReviewError("git_error", 500, res.stderr.trim() || "git status failed.");
    }
    const entries = parsePorcelainZ(res.stdout);
    return entries.find((e) => e.path === relPath) ?? null;
  }

  async readFileDiff(relPath: string): Promise<DiffFilePatch> {
    const { relPath: normalized, absPath } = await this.resolveConfinedPath(relPath);
    const entry = await this.getSingleFileStatus(normalized);
    if (!entry) {
      throw new DiffReviewError("not_found", 404, `No pending changes for ${normalized}.`);
    }

    if (entry.status === "untracked") {
      const st = await lstat(absPath);
      if (!st.isFile()) {
        throw new DiffReviewError("invalid_file", 400, `${normalized} is not a regular file.`);
      }
      const raw = await readFile(absPath);
      const probe = raw.subarray(0, Math.min(raw.length, 8192));
      if (probe.includes(0)) {
        return {
          path: normalized,
          status: "untracked",
          patch: `--- /dev/null\n+++ b/${normalized}\nBinary file (${raw.length} bytes)\n`,
        };
      }

      const truncated = raw.length > UNTRACKED_PREVIEW_CAP_BYTES;
      const slice = truncated ? raw.subarray(0, UNTRACKED_PREVIEW_CAP_BYTES) : raw;
      const text = slice.toString("utf8");
      const rawLines = text.length === 0 ? [] : text.split(/\r?\n/);
      if (rawLines.length > 0 && text.endsWith("\n")) {
        rawLines.pop();
      }

      const header = `--- /dev/null\n+++ b/${normalized}\n@@ -0,0 +1,${rawLines.length} @@\n`;
      const body = rawLines.map((line) => `+${line}`).join("\n");
      const suffix = truncated ? "\n... (truncated at 64 KB)\n" : body.length > 0 ? "\n" : "";
      let patch = header + body + suffix;
      if (Buffer.byteLength(patch, "utf8") > UNTRACKED_PREVIEW_CAP_BYTES + 256) {
        const capBuf = Buffer.from(patch, "utf8").subarray(0, UNTRACKED_PREVIEW_CAP_BYTES);
        patch = `${capBuf.toString("utf8")}\n... (truncated at 64 KB)\n`;
      }

      return {
        path: normalized,
        status: "untracked",
        patch,
      };
    }

    const hasHead = await this.hasHeadCommit();
    const diffArgs = hasHead
      ? ["diff", "HEAD", "--", normalized]
      : ["diff", "--cached", "--", normalized];
    const diffRes = await this.runGit(diffArgs);
    if (diffRes.exitCode !== 0) {
      throw new DiffReviewError("git_error", 500, diffRes.stderr.trim() || "git diff failed.");
    }

    return {
      path: normalized,
      status: entry.status,
      patch: diffRes.stdout,
    };
  }

  async acceptFile(relPath: string): Promise<{ path: string; accepted: true }> {
    const { relPath: normalized } = await this.resolveConfinedPath(relPath);
    const entry = await this.getSingleFileStatus(normalized);
    if (!entry) {
      throw new DiffReviewError("not_found", 404, `No pending changes to accept for ${normalized}.`);
    }

    const addRes = await this.runGit(["add", "--", normalized]);
    if (addRes.exitCode !== 0) {
      throw new DiffReviewError("git_error", 500, addRes.stderr.trim() || "git add failed.");
    }

    return { path: normalized, accepted: true };
  }

  async revertFile(relPath: string): Promise<{ path: string; reverted: true; action: "checkout" | "removed" }> {
    const { relPath: normalized, absPath } = await this.resolveConfinedPath(relPath);
    const entry = await this.getSingleFileStatus(normalized);
    if (!entry) {
      throw new DiffReviewError("not_found", 404, `No pending changes to revert for ${normalized}.`);
    }

    if (entry.status === "untracked") {
      const st = await lstat(absPath);
      if (st.isDirectory()) {
        throw new DiffReviewError("invalid_file", 400, "Refusing to remove a directory.");
      }
      await unlink(absPath);
      return { path: normalized, reverted: true, action: "removed" };
    }

    const hasHead = await this.hasHeadCommit();
    if (entry.x !== " " && entry.x !== "?") {
      // Staged change: check whether the file exists in HEAD.
      const inHead = hasHead && (await this.runGit(["cat-file", "-e", `HEAD:${normalized}`])).exitCode === 0;
      if (inHead) {
        const res = await this.runGit(["checkout", "HEAD", "--", normalized]);
        if (res.exitCode !== 0) {
          throw new DiffReviewError("git_error", 500, res.stderr.trim() || "git checkout HEAD failed.");
        }
        return { path: normalized, reverted: true, action: "checkout" };
      }
      // Newly staged file not present in HEAD: unstage and remove from workspace.
      const rmRes = await this.runGit(["rm", "-f", "--", normalized]);
      if (rmRes.exitCode !== 0) {
        throw new DiffReviewError("git_error", 500, rmRes.stderr.trim() || "git rm failed.");
      }
      return { path: normalized, reverted: true, action: "removed" };
    }

    const checkoutRes = await this.runGit(["checkout", "--", normalized]);
    if (checkoutRes.exitCode !== 0) {
      throw new DiffReviewError("git_error", 500, checkoutRes.stderr.trim() || "git checkout failed.");
    }
    return { path: normalized, reverted: true, action: "checkout" };
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: RESPONSE_HEADERS });
}

function errorResponse(status: number, code: string, message?: string): Response {
  return jsonResponse(message ? { ok: false, error: code, message } : { ok: false, error: code }, status);
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const ct = request.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|\s*$)/i.test(ct)) return null;
  const text = await request.text();
  if (text.length > 64 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function createDiffReviewApi({ service, authorize }: DiffReviewApiOptions) {
  return async function diffReviewApi(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    if (pathname !== "/api/diff" && !pathname.startsWith("/api/diff/")) {
      return null;
    }

    const isOwner = await authorize(request);
    if (!isOwner) {
      return errorResponse(403, "owner_only");
    }

    const method = request.method.toUpperCase();

    try {
      if (pathname === "/api/diff/changes") {
        if (method !== "GET") return errorResponse(405, "method_not_allowed");
        const changes = await service.listChanges();
        return jsonResponse({ ok: true, changes });
      }

      if (pathname === "/api/diff/file") {
        if (method !== "GET") return errorResponse(405, "method_not_allowed");
        const relPath = url.searchParams.get("path");
        if (!relPath) return errorResponse(400, "missing_path");
        const diff = await service.readFileDiff(relPath);
        return jsonResponse({ ok: true, ...diff });
      }

      if (pathname === "/api/diff/accept") {
        if (method !== "POST") return errorResponse(405, "method_not_allowed");
        const body = await readJsonBody(request);
        if (!body || typeof body.path !== "string") {
          return errorResponse(400, "invalid_request");
        }
        const result = await service.acceptFile(body.path);
        return jsonResponse({ ok: true, ...result });
      }

      if (pathname === "/api/diff/revert") {
        if (method !== "POST") return errorResponse(405, "method_not_allowed");
        const body = await readJsonBody(request);
        if (!body || typeof body.path !== "string") {
          return errorResponse(400, "invalid_request");
        }
        const result = await service.revertFile(body.path);
        return jsonResponse({ ok: true, ...result });
      }

      return errorResponse(404, "not_found");
    } catch (err: unknown) {
      if (err instanceof DiffReviewError) {
        return errorResponse(err.status, err.code, err.message);
      }
      return errorResponse(500, "internal_error", err instanceof Error ? err.message : "Unknown error");
    }
  };
}
