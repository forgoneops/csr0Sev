import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SafeCommandError,
  SafeCommandExecutor,
  smoke,
} from "../src/index.ts";

describe("modules/caesar-terminal SafeCommandExecutor", () => {
  let root = "";
  let outside = "";

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "caesar-term-root-"));
    outside = await mkdtemp(join(tmpdir(), "caesar-term-outside-"));
    await mkdir(join(root, "sub"), { recursive: true });
    await symlink(outside, join(root, "escape-link"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  test("runs bounded argv-only commands, streams stdout/stderr, and confines cwd", async () => {
    const exec = new SafeCommandExecutor({ rootDir: root });
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    const res = await exec.execute({
      binary: process.execPath,
      args: ["-e", "console.log(process.cwd()); console.error('warn-line');"],
      cwd: "sub",
      onStdout: (c) => stdoutChunks.push(c),
      onStderr: (c) => stderrChunks.push(c),
    });

    expect(res.exitCode).toBe(0);
    expect(res.truncated).toBe(false);
    expect(res.timedOut).toBe(false);
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
    expect(res.stdout.trim()).toEndWith("/sub");
    expect(res.stderr.trim()).toBe("warn-line");
    expect(stdoutChunks.join("")).toBe(res.stdout);
    expect(stderrChunks.join("")).toBe(res.stderr);
    expect(smoke()).toBe(true);
  });

  test("rejects cwd traversal and symlink escape outside rootDir", async () => {
    const exec = new SafeCommandExecutor({ rootDir: root });

    await expect(
      exec.execute({ binary: process.execPath, args: ["-v"], cwd: ".." }),
    ).rejects.toMatchObject({ code: "cwd_outside_root" });

    await expect(
      exec.execute({ binary: process.execPath, args: ["-v"], cwd: "escape-link" }),
    ).rejects.toMatchObject({ code: "cwd_outside_root" });
  });

  test("rejects NUL bytes in binary, args, cwd, and env", async () => {
    const exec = new SafeCommandExecutor({ rootDir: root });

    await expect(
      exec.execute({ binary: "echo\0bad" }),
    ).rejects.toMatchObject({ code: "nul_byte" });

    await expect(
      exec.execute({ binary: process.execPath, args: ["ok", "bad\0arg"] }),
    ).rejects.toMatchObject({ code: "nul_byte" });

    await expect(
      exec.execute({ binary: process.execPath, args: ["-v"], cwd: "sub\0" }),
    ).rejects.toMatchObject({ code: "nul_byte" });

    await expect(
      exec.execute({ binary: process.execPath, args: ["-v"], env: { BAD: "x\0y" } }),
    ).rejects.toMatchObject({ code: "nul_byte" });
  });

  test("blocks shell wrappers by default and allows only with explicit owner opt-in", async () => {
    const exec = new SafeCommandExecutor({ rootDir: root });

    for (const wrapper of ["sh", "/bin/sh", "bash", "powershell.exe", "cmd.exe"]) {
      await expect(
        exec.execute({ binary: wrapper, args: ["-c", "echo hi"] }),
      ).rejects.toMatchObject({ code: "shell_wrapper_blocked" });
    }

    // Agents are always refused even with allowShellWrappers.
    await expect(
      exec.execute({
        binary: process.execPath,
        args: ["-v"],
        role: "agent",
      }),
    ).rejects.toBeInstanceOf(SafeCommandError);

    // Explicit owner opt-in permits shell wrapper execution.
    const allowed = await exec.execute({
      binary: "sh",
      args: ["-c", "printf owner-ok"],
      allowShellWrappers: true,
    });
    expect(allowed.exitCode).toBe(0);
    expect(allowed.stdout).toBe("owner-ok");
  });

  test("caps output bytes and marks truncated=true", async () => {
    const exec = new SafeCommandExecutor({ rootDir: root, maxOutputBytes: 256 });
    const res = await exec.execute({
      binary: process.execPath,
      args: ["-e", "process.stdout.write('A'.repeat(2048));"],
    });

    expect(res.exitCode).toBe(0);
    expect(res.truncated).toBe(true);
    expect(Buffer.byteLength(res.stdout, "utf8")).toBeLessThanOrEqual(256);
  });

  test("kills commands that exceed timeoutMs", async () => {
    const exec = new SafeCommandExecutor({ rootDir: root, timeoutMs: 150 });
    const res = await exec.execute({
      binary: process.execPath,
      args: ["-e", "setTimeout(() => {}, 10000);"],
    });

    expect(res.timedOut).toBe(true);
    expect(res.exitCode).toBe(-1);
  });
});
