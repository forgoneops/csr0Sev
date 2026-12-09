import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiffReviewApi, DiffReviewError, DiffReviewService } from "../src/index.ts";

async function git(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "CAESAR Test",
      GIT_AUTHOR_EMAIL: "test@caesar.local",
      GIT_COMMITTER_NAME: "CAESAR Test",
      GIT_COMMITTER_EMAIL: "test@caesar.local",
    },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${stderr}`);
  }
  return stdout;
}

describe("DiffReviewService", () => {
  let repoDir = "";
  let outsideDir = "";
  let service: DiffReviewService;

  beforeEach(async () => {
    repoDir = mkdtempSync(join(tmpdir(), "caesar-diff-review-repo-"));
    outsideDir = mkdtempSync(join(tmpdir(), "caesar-diff-review-outside-"));
    writeFileSync(join(outsideDir, "secret.txt"), "outside-secret\n", "utf8");

    await git(repoDir, ["init"]);
    await git(repoDir, ["config", "user.name", "CAESAR Test"]);
    await git(repoDir, ["config", "user.email", "test@caesar.local"]);

    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(join(repoDir, "README.md"), "line 1\nline 2\nline 3\n", "utf8");
    writeFileSync(join(repoDir, "src/app.ts"), "export const version = 1;\n", "utf8");
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "initial commit"]);

    service = new DiffReviewService({ workspaceRoot: repoDir });
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  test("listChanges returns modified, deleted, and untracked files with line stats", async () => {
    writeFileSync(join(repoDir, "README.md"), "line 1\nline two\nline 3\nline 4\n", "utf8");
    writeFileSync(join(repoDir, "src/notes.txt"), "alpha\nbeta\ngamma\n", "utf8");
    rmSync(join(repoDir, "src/app.ts"));

    const changes = await service.listChanges();
    expect(changes).toEqual([
      { path: "README.md", status: "modified", additions: 2, deletions: 1 },
      { path: "src/app.ts", status: "deleted", additions: 0, deletions: 1 },
      { path: "src/notes.txt", status: "untracked", additions: 3, deletions: 0 },
    ]);
  });

  test("readFileDiff returns git diff for modified file and unified preview for untracked file", async () => {
    writeFileSync(join(repoDir, "README.md"), "line 1\nline 2 updated\nline 3\n", "utf8");
    writeFileSync(join(repoDir, "src/new.ts"), "export const ok = true;\n", "utf8");

    const modDiff = await service.readFileDiff("README.md");
    expect(modDiff.path).toBe("README.md");
    expect(modDiff.status).toBe("modified");
    expect(modDiff.patch).toContain("-line 2");
    expect(modDiff.patch).toContain("+line 2 updated");

    const untrackedDiff = await service.readFileDiff("src/new.ts");
    expect(untrackedDiff.path).toBe("src/new.ts");
    expect(untrackedDiff.status).toBe("untracked");
    expect(untrackedDiff.patch).toContain("--- /dev/null");
    expect(untrackedDiff.patch).toContain("+++ b/src/new.ts");
    expect(untrackedDiff.patch).toContain("+export const ok = true;");
  });

  test("readFileDiff caps large untracked file preview at 64 KB", async () => {
    const bigLine = "a".repeat(1024) + "\n";
    writeFileSync(join(repoDir, "large.txt"), bigLine.repeat(100), "utf8");

    const diff = await service.readFileDiff("large.txt");
    expect(diff.status).toBe("untracked");
    expect(diff.patch).toContain("truncated at 64 KB");
    expect(Buffer.byteLength(diff.patch, "utf8")).toBeLessThanOrEqual(64 * 1024 + 512);
  });

  test("acceptFile stages modified and untracked files", async () => {
    writeFileSync(join(repoDir, "README.md"), "line 1\naccepted\nline 3\n", "utf8");
    writeFileSync(join(repoDir, "src/added.ts"), "export const x = 42;\n", "utf8");

    const res1 = await service.acceptFile("README.md");
    const res2 = await service.acceptFile("src/added.ts");
    expect(res1).toEqual({ path: "README.md", accepted: true });
    expect(res2).toEqual({ path: "src/added.ts", accepted: true });

    const porcelain = await git(repoDir, ["status", "--porcelain=v1"]);
    expect(porcelain).toContain("M  README.md");
    expect(porcelain).toContain("A  src/added.ts");
  });

  test("revertFile restores modified tracked file and removes untracked file", async () => {
    writeFileSync(join(repoDir, "README.md"), "modified content\n", "utf8");
    writeFileSync(join(repoDir, "scratch.txt"), "temporary\n", "utf8");

    const r1 = await service.revertFile("README.md");
    expect(r1).toEqual({ path: "README.md", reverted: true, action: "checkout" });
    expect(readFileSync(join(repoDir, "README.md"), "utf8")).toBe("line 1\nline 2\nline 3\n");

    const r2 = await service.revertFile("scratch.txt");
    expect(r2).toEqual({ path: "scratch.txt", reverted: true, action: "removed" });
    expect(existsSync(join(repoDir, "scratch.txt"))).toBe(false);

    const remaining = await service.listChanges();
    expect(remaining).toEqual([]);
  });

  test("rejects path traversal, absolute paths, NUL bytes, .git, and escaping symlinks", async () => {
    symlinkSync(join(outsideDir, "secret.txt"), join(repoDir, "escape-link.txt"));

    const badPaths = [
      "../etc/passwd",
      "src/../../etc/passwd",
      "/etc/passwd",
      "README.md\0.txt",
      ".git/config",
      ".git/HEAD",
      "escape-link.txt",
    ];

    for (const bad of badPaths) {
      await expect(service.readFileDiff(bad)).rejects.toBeInstanceOf(DiffReviewError);
      await expect(service.acceptFile(bad)).rejects.toBeInstanceOf(DiffReviewError);
      await expect(service.revertFile(bad)).rejects.toBeInstanceOf(DiffReviewError);
    }

    // Ensure outside file and .git/config were untouched.
    expect(readFileSync(join(outsideDir, "secret.txt"), "utf8")).toBe("outside-secret\n");
    expect(existsSync(join(repoDir, ".git/config"))).toBe(true);
  });
});

describe("createDiffReviewApi", () => {
  let repoDir = "";
  let service: DiffReviewService;

  beforeEach(async () => {
    repoDir = mkdtempSync(join(tmpdir(), "caesar-diff-api-"));
    await git(repoDir, ["init"]);
    await git(repoDir, ["config", "user.name", "CAESAR Test"]);
    await git(repoDir, ["config", "user.email", "test@caesar.local"]);
    writeFileSync(join(repoDir, "hello.txt"), "hello\n", "utf8");
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "init"]);

    writeFileSync(join(repoDir, "hello.txt"), "hello world\n", "utf8");
    writeFileSync(join(repoDir, "extra.txt"), "new file\n", "utf8");

    service = new DiffReviewService({ workspaceRoot: repoDir });
  });

  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  test("returns 403 owner_only for non-owner agents on every diff endpoint", async () => {
    const api = createDiffReviewApi({
      service,
      authorize: (req) => req.headers.get("x-role") === "owner",
    });

    const requests = [
      new Request("http://caesar.local/api/diff/changes", { headers: { "x-role": "agent" } }),
      new Request("http://caesar.local/api/diff/file?path=hello.txt", { headers: { "x-role": "agent" } }),
      new Request("http://caesar.local/api/diff/accept", {
        method: "POST",
        headers: { "content-type": "application/json", "x-role": "agent" },
        body: JSON.stringify({ path: "hello.txt" }),
      }),
      new Request("http://caesar.local/api/diff/revert", {
        method: "POST",
        headers: { "content-type": "application/json", "x-role": "agent" },
        body: JSON.stringify({ path: "hello.txt" }),
      }),
    ];

    for (const req of requests) {
      const res = await api(req);
      expect(res).not.toBeNull();
      expect(res!.status).toBe(403);
      const data = (await res!.json()) as { ok: boolean; error: string };
      expect(data).toEqual({ ok: false, error: "owner_only" });
    }
  });

  test("allows owner to list, inspect, accept, and revert changes over HTTP and blocks traversal", async () => {
    const api = createDiffReviewApi({
      service,
      authorize: (req) => req.headers.get("x-role") === "owner",
    });

    // Unrelated path returns null
    const unrelated = await api(new Request("http://caesar.local/api/health"));
    expect(unrelated).toBeNull();

    // GET /api/diff/changes
    const listRes = await api(
      new Request("http://caesar.local/api/diff/changes", { headers: { "x-role": "owner" } }),
    );
    expect(listRes!.status).toBe(200);
    const listBody = (await listRes!.json()) as { ok: boolean; changes: Array<{ path: string; status: string }> };
    expect(listBody.ok).toBe(true);
    expect(listBody.changes.map((c) => c.path)).toEqual(["extra.txt", "hello.txt"]);

    // GET /api/diff/file?path=hello.txt
    const fileRes = await api(
      new Request("http://caesar.local/api/diff/file?path=hello.txt", { headers: { "x-role": "owner" } }),
    );
    expect(fileRes!.status).toBe(200);
    const fileBody = (await fileRes!.json()) as { ok: boolean; path: string; status: string; patch: string };
    expect(fileBody.ok).toBe(true);
    expect(fileBody.patch).toContain("+hello world");

    // Path traversal over HTTP returns 400
    const badRes = await api(
      new Request("http://caesar.local/api/diff/file?path=../etc/passwd", { headers: { "x-role": "owner" } }),
    );
    expect(badRes!.status).toBe(400);

    // POST /api/diff/accept
    const acceptRes = await api(
      new Request("http://caesar.local/api/diff/accept", {
        method: "POST",
        headers: { "content-type": "application/json", "x-role": "owner" },
        body: JSON.stringify({ path: "hello.txt" }),
      }),
    );
    expect(acceptRes!.status).toBe(200);
    expect(await acceptRes!.json()).toEqual({ ok: true, path: "hello.txt", accepted: true });

    // POST /api/diff/revert on untracked file
    const revertRes = await api(
      new Request("http://caesar.local/api/diff/revert", {
        method: "POST",
        headers: { "content-type": "application/json", "x-role": "owner" },
        body: JSON.stringify({ path: "extra.txt" }),
      }),
    );
    expect(revertRes!.status).toBe(200);
    expect(await revertRes!.json()).toEqual({ ok: true, path: "extra.txt", reverted: true, action: "removed" });
    expect(existsSync(join(repoDir, "extra.txt"))).toBe(false);
  });
});
