import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";

export const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

export const BLOCKED_SHELL_WRAPPERS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "fish",
  "ksh",
  "csh",
  "tcsh",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
]);

export type SafeCommandErrorCode =
  | "owner_only"
  | "empty_command"
  | "nul_byte"
  | "shell_wrapper_blocked"
  | "cwd_outside_root"
  | "cwd_invalid"
  | "spawn_failed";

export class SafeCommandError extends Error {
  constructor(
    readonly code: SafeCommandErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SafeCommandError";
  }
}

export interface SafeCommandExecutorOptions {
  /** Workspace root directory; all `cwd` paths must resolve within this directory. */
  rootDir: string;
  /** Default command timeout in ms (default 15_000). */
  timeoutMs?: number;
  /** Maximum combined stdout + stderr bytes captured before truncation (default 65_536). */
  maxOutputBytes?: number;
  /** Explicit owner opt-in to allow shell wrapper binaries (default false). */
  allowShellWrappers?: boolean;
}

export interface SafeCommandRequest {
  binary: string;
  args?: string[];
  /** Working directory relative to `rootDir`, or an absolute path inside `rootDir`. */
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Caller role; strictly owner-only (default "owner"). */
  role?: "owner" | "agent";
  /** Per-call owner opt-in to allow shell wrappers (default false). */
  allowShellWrappers?: boolean;
  /** Optional streaming callbacks invoked as chunks arrive (bounded by maxOutputBytes). */
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface SafeCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
  timedOut: boolean;
}

function hasNul(value: string): boolean {
  return value.includes("\0");
}

function isConfinedPath(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const rel = relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function normalizeBinaryBase(binary: string): string {
  // Handle both POSIX and Windows separators regardless of host OS.
  const normalized = binary.replace(/\\/g, "/");
  return basename(normalized).toLowerCase();
}

/**
 * Runs bounded, non-interactive argv-only commands (`Bun.spawn([binary, ...args])`,
 * never `shell: true`) with cwd confinement, 15s default timeout, 64 KB default
 * output cap, NUL-byte rejection, and shell-wrapper blocking unless explicitly
 * allowed by the owner.
 */
export class SafeCommandExecutor {
  private readonly rootDir: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly allowShellWrappers: boolean;

  constructor(opts: SafeCommandExecutorOptions) {
    if (!opts || typeof opts.rootDir !== "string" || !opts.rootDir.trim() || hasNul(opts.rootDir)) {
      throw new SafeCommandError("cwd_invalid", "rootDir must be a valid non-empty path.");
    }
    this.rootDir = resolve(opts.rootDir);
    this.timeoutMs = Math.max(50, opts.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS);
    this.maxOutputBytes = Math.max(64, opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
    this.allowShellWrappers = opts.allowShellWrappers === true;
  }

  async execute(req: SafeCommandRequest): Promise<SafeCommandResult> {
    if ((req.role ?? "owner") !== "owner") {
      throw new SafeCommandError("owner_only", "Command execution is owner-only.");
    }

    if (typeof req.binary !== "string" || !req.binary.trim()) {
      throw new SafeCommandError("empty_command", "Command binary must be a non-empty string.");
    }
    if (hasNul(req.binary)) {
      throw new SafeCommandError("nul_byte", "Command binary must not contain NUL bytes.");
    }

    const args = req.args ?? [];
    for (const arg of args) {
      if (typeof arg !== "string" || hasNul(arg)) {
        throw new SafeCommandError("nul_byte", "Command arguments must not contain NUL bytes.");
      }
    }

    if (req.cwd !== undefined && hasNul(req.cwd)) {
      throw new SafeCommandError("nul_byte", "Working directory must not contain NUL bytes.");
    }

    if (req.env) {
      for (const [k, v] of Object.entries(req.env)) {
        if (hasNul(k) || hasNul(v)) {
          throw new SafeCommandError("nul_byte", "Environment variables must not contain NUL bytes.");
        }
      }
    }

    const allowShell = this.allowShellWrappers || req.allowShellWrappers === true;
    const base = normalizeBinaryBase(req.binary.trim());
    if (!allowShell && BLOCKED_SHELL_WRAPPERS.has(base)) {
      throw new SafeCommandError(
        "shell_wrapper_blocked",
        `Shell wrapper '${base}' is blocked unless explicitly allowed by the owner.`,
      );
    }

    let realRoot: string;
    try {
      realRoot = await realpath(this.rootDir);
    } catch {
      throw new SafeCommandError("cwd_invalid", "Configured rootDir does not exist.");
    }

    const requestedCwd = req.cwd ? resolve(realRoot, req.cwd) : realRoot;
    if (!isConfinedPath(realRoot, requestedCwd)) {
      throw new SafeCommandError(
        "cwd_outside_root",
        `Working directory '${req.cwd}' escapes rootDir.`,
      );
    }

    let realCwd: string;
    try {
      realCwd = await realpath(requestedCwd);
      const st = await stat(realCwd);
      if (!st.isDirectory()) {
        throw new SafeCommandError("cwd_invalid", "Working directory is not a directory.");
      }
    } catch (err) {
      if (err instanceof SafeCommandError) throw err;
      throw new SafeCommandError("cwd_invalid", "Working directory does not exist.");
    }

    if (!isConfinedPath(realRoot, realCwd)) {
      throw new SafeCommandError(
        "cwd_outside_root",
        `Resolved working directory escapes rootDir.`,
      );
    }

    const timeoutMs = Math.max(50, req.timeoutMs ?? this.timeoutMs);
    const maxOutputBytes = Math.max(64, req.maxOutputBytes ?? this.maxOutputBytes);
    const startedAt = Date.now();

    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn([req.binary.trim(), ...args], {
        cwd: realCwd,
        env: req.env ? { ...process.env, ...req.env } : undefined,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (err) {
      throw new SafeCommandError(
        "spawn_failed",
        err instanceof Error ? err.message : String(err),
      );
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill("SIGKILL");
      } catch {
        try {
          proc.kill();
        } catch {
          // Process already exited.
        }
      }
    }, timeoutMs);

    const budget = { used: 0, max: maxOutputBytes, truncated: false };

    const consume = async (
      stream: ReadableStream<Uint8Array> | number | null | undefined,
      onChunk?: (text: string) => void,
    ): Promise<string> => {
      if (!stream || typeof stream === "number") return "";
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let out = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          const remaining = budget.max - budget.used;
          if (remaining <= 0) {
            budget.truncated = true;
            continue;
          }
          if (value.byteLength <= remaining) {
            budget.used += value.byteLength;
            const text = decoder.decode(value, { stream: true });
            out += text;
            if (text && onChunk) onChunk(text);
          } else {
            budget.used += remaining;
            budget.truncated = true;
            const text = decoder.decode(value.subarray(0, remaining), { stream: true });
            out += text;
            if (text && onChunk) onChunk(text);
          }
        }
        const tail = decoder.decode();
        if (tail) {
          out += tail;
          if (onChunk) onChunk(tail);
        }
      } finally {
        reader.releaseLock();
      }
      return out;
    };

    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        consume(proc.stdout, req.onStdout),
        consume(proc.stderr, req.onStderr),
        proc.exited,
      ]);
      return {
        exitCode: timedOut ? -1 : exitCode,
        stdout,
        stderr,
        durationMs: Math.max(0, Date.now() - startedAt),
        truncated: budget.truncated,
        timedOut,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
