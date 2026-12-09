import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  detectCuaPlatform,
  type CuaAction,
  type CuaDriver,
  type CuaElement,
  type CuaPlatform,
  type CuaSnapshot,
} from "./cua.ts";

export interface HostCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface HostCommandRunnerOptions {
  timeoutMs?: number;
  maxBytes?: number;
  cwd?: string;
}

export type HostCommandRunner = (
  argv: string[],
  opts?: HostCommandRunnerOptions,
) => Promise<HostCommandResult>;

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 256 * 1024;
const WINDOWS_EXTS = [".exe", ".cmd", ".bat", ".com"];

function hasNul(value: string): boolean {
  return value.includes("\0");
}

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    const st = statSync(candidate);
    if (!st.isFile()) return false;
    accessSync(candidate, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks whether an executable exists in `searchPath` (defaulting to `process.env.PATH`)
 * without executing it. Returns the resolved executable path or `null` if not found.
 * Passing `searchPath = ""` explicitly disables PATH lookup and returns `null`.
 */
export function probeBinary(
  name: string,
  searchPath?: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!trimmed || hasNul(trimmed)) return null;

  if (isAbsolute(trimmed)) {
    return isExecutableFile(trimmed, platform) ? trimmed : null;
  }

  // Reject relative path traversal in binary names.
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return null;
  }

  const rawPath = searchPath !== undefined ? searchPath : (process.env.PATH ?? "");
  if (!rawPath) return null;

  const delimiter = platform === "win32" ? ";" : ":";
  const dirs = rawPath.split(delimiter).map((d) => d.trim()).filter(Boolean);
  const candidates =
    platform === "win32" && !/\.[a-z0-9]+$/i.test(trimmed)
      ? [trimmed, ...WINDOWS_EXTS.map((ext) => `${trimmed}${ext}`)]
      : [trimmed];

  for (const dir of dirs) {
    if (hasNul(dir)) continue;
    for (const file of candidates) {
      const fullPath = join(dir, file);
      if (isExecutableFile(fullPath, platform)) {
        return fullPath;
      }
    }
  }
  return null;
}

async function readStreamCapped(
  stream: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
): Promise<string> {
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total < maxBytes) {
        const remaining = maxBytes - total;
        const slice = value.byteLength <= remaining ? value : value.subarray(0, remaining);
        chunks.push(slice);
        total += slice.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/**
 * Default argv-only command runner backed by `Bun.spawn`.
 * Never uses `shell: true`. Enforces timeout and output byte caps.
 */
export async function runHostCommand(
  argv: string[],
  opts: HostCommandRunnerOptions = {},
): Promise<HostCommandResult> {
  if (!Array.isArray(argv) || argv.length === 0) {
    return { exitCode: -1, stdout: "", stderr: "empty_argv", timedOut: false };
  }
  for (const arg of argv) {
    if (typeof arg !== "string" || hasNul(arg)) {
      return { exitCode: -1, stdout: "", stderr: "invalid_argv", timedOut: false };
    }
  }

  const timeoutMs = Math.max(100, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxBytes = Math.max(1024, opts.maxBytes ?? DEFAULT_MAX_BYTES);

  const proc = Bun.spawn(argv, {
    cwd: opts.cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // Process may have already exited.
    }
  }, timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      readStreamCapped(proc.stdout, maxBytes),
      readStreamCapped(proc.stderr, maxBytes),
      proc.exited,
    ]);
    return {
      exitCode: timedOut ? -1 : exitCode,
      stdout,
      stderr,
      timedOut,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ── Host Clipboard Driver ───────────────────────────────────────────────────

export type HostClipboardBackend = "wl-paste" | "xclip" | "pbpaste" | "powershell" | null;

export type HostClipboardReadResult =
  | { ok: true; text: string; backend: Exclude<HostClipboardBackend, null> }
  | { ok: false; reason: "not_connected" | "command_failed" | "timeout"; detail?: string };

export interface HostClipboardDriver {
  readonly available: boolean;
  readonly backend: HostClipboardBackend;
  readonly binaryPath: string | null;
  readText(): Promise<HostClipboardReadResult>;
}

export interface HostClipboardDriverOptions {
  platform?: NodeJS.Platform;
  searchPath?: string;
  timeoutMs?: number;
  maxBytes?: number;
  runner?: HostCommandRunner;
}

function detectClipboardBackend(
  platform: NodeJS.Platform,
  searchPath?: string,
): { backend: HostClipboardBackend; binaryPath: string | null; argv: string[] } {
  if (platform === "linux") {
    const wlPaste = probeBinary("wl-paste", searchPath, platform);
    if (wlPaste) {
      return { backend: "wl-paste", binaryPath: wlPaste, argv: [wlPaste, "--no-newline"] };
    }
    const xclip = probeBinary("xclip", searchPath, platform);
    if (xclip) {
      return { backend: "xclip", binaryPath: xclip, argv: [xclip, "-selection", "clipboard", "-o"] };
    }
    return { backend: null, binaryPath: null, argv: [] };
  }

  if (platform === "darwin") {
    const pbpaste = probeBinary("pbpaste", searchPath, platform);
    if (pbpaste) {
      return { backend: "pbpaste", binaryPath: pbpaste, argv: [pbpaste] };
    }
    return { backend: null, binaryPath: null, argv: [] };
  }

  if (platform === "win32") {
    const ps = probeBinary("powershell.exe", searchPath, platform);
    if (ps) {
      return {
        backend: "powershell",
        binaryPath: ps,
        argv: [ps, "-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"],
      };
    }
    return { backend: null, binaryPath: null, argv: [] };
  }

  return { backend: null, binaryPath: null, argv: [] };
}

/**
 * Detects an OS clipboard CLI (`wl-paste` / `xclip` on Linux, `pbpaste` on macOS,
 * `powershell.exe` on Windows) and returns a safe reader that never throws and
 * cleanly reports `{ ok: false, reason: "not_connected" }` when unavailable.
 */
export function createHostClipboardDriver(opts: HostClipboardDriverOptions = {}): HostClipboardDriver {
  const platform = opts.platform ?? process.platform;
  const detected = detectClipboardBackend(platform, opts.searchPath);
  const runner = opts.runner ?? runHostCommand;
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;

  if (!detected.backend || !detected.binaryPath) {
    return {
      available: false,
      backend: null,
      binaryPath: null,
      async readText(): Promise<HostClipboardReadResult> {
        return { ok: false, reason: "not_connected" };
      },
    };
  }

  const backend = detected.backend;
  const argv = detected.argv;

  return {
    available: true,
    backend,
    binaryPath: detected.binaryPath,
    async readText(): Promise<HostClipboardReadResult> {
      try {
        const res = await runner(argv, { timeoutMs, maxBytes });
        if (res.timedOut) {
          return { ok: false, reason: "timeout", detail: `${backend} timed out` };
        }
        if (res.exitCode !== 0) {
          return {
            ok: false,
            reason: "command_failed",
            detail: res.stderr.trim() || `${backend} exited with code ${res.exitCode}`,
          };
        }
        return { ok: true, text: res.stdout, backend };
      } catch (err) {
        return {
          ok: false,
          reason: "command_failed",
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

// ── Host CUA Driver ─────────────────────────────────────────────────────────

export interface HostCuaDriverOptions {
  binaryName?: string;
  platform?: NodeJS.Platform;
  searchPath?: string;
  timeoutMs?: number;
  maxBytes?: number;
  runner?: HostCommandRunner;
}

function normalizeElements(raw: unknown): CuaElement[] {
  if (!Array.isArray(raw)) return [];
  const out: CuaElement[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.token !== "string" || !obj.token) continue;
    const el: CuaElement = {
      token: obj.token,
      role: typeof obj.role === "string" ? obj.role : "unknown",
      name: typeof obj.name === "string" ? obj.name : "",
    };
    if (obj.bounds && typeof obj.bounds === "object") {
      const b = obj.bounds as Record<string, unknown>;
      if (
        typeof b.x === "number" &&
        typeof b.y === "number" &&
        typeof b.w === "number" &&
        typeof b.h === "number"
      ) {
        el.bounds = { x: b.x, y: b.y, w: b.w, h: b.h };
      }
    }
    out.push(el);
  }
  return out;
}

function parseCuaSnapshot(stdout: string, fallbackPlatform: CuaPlatform): CuaSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("cua-driver returned invalid JSON for snapshot");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("cua-driver snapshot payload must be an object");
  }
  const obj = parsed as Record<string, unknown>;
  const snapshotId = typeof obj.snapshotId === "string" && obj.snapshotId ? obj.snapshotId : "";
  if (!snapshotId) {
    throw new Error("cua-driver snapshot missing snapshotId");
  }
  const platform =
    obj.platform === "linux-atspi" ||
    obj.platform === "windows-uia" ||
    obj.platform === "macos-ax" ||
    obj.platform === "unknown"
      ? obj.platform
      : fallbackPlatform;

  return {
    snapshotId,
    appName: typeof obj.appName === "string" ? obj.appName : "",
    windowTitle: typeof obj.windowTitle === "string" ? obj.windowTitle : "",
    platform,
    elements: normalizeElements(obj.elements),
    capturedAt: typeof obj.capturedAt === "string" ? obj.capturedAt : new Date().toISOString(),
  };
}

/**
 * Detects `cua-driver` in `PATH` and wraps it into a `CuaDriver` using argv-only
 * `Bun.spawn` calls with bounded timeouts. Returns `null` when `cua-driver` is not
 * installed so `ComputerUseController` cleanly reports `not_connected`.
 */
export function createHostCuaDriver(opts: HostCuaDriverOptions = {}): CuaDriver | null {
  const platform = opts.platform ?? process.platform;
  const binaryName = opts.binaryName ?? "cua-driver";
  const binaryPath = probeBinary(binaryName, opts.searchPath, platform);
  if (!binaryPath) return null;

  const runner = opts.runner ?? runHostCommand;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const cuaPlatform = detectCuaPlatform(platform);

  return {
    platform: cuaPlatform,
    async snapshot(snapshotOpts?: { app?: string }): Promise<CuaSnapshot> {
      const argv = [binaryPath, "snapshot", "--json"];
      if (snapshotOpts?.app !== undefined) {
        if (hasNul(snapshotOpts.app)) {
          throw new Error("invalid app filter: contains NUL byte");
        }
        argv.push("--app", snapshotOpts.app);
      }
      const res = await runner(argv, { timeoutMs, maxBytes });
      if (res.timedOut) {
        throw new Error(`cua-driver snapshot timed out after ${timeoutMs}ms`);
      }
      if (res.exitCode !== 0) {
        throw new Error(res.stderr.trim() || `cua-driver snapshot exited with code ${res.exitCode}`);
      }
      return parseCuaSnapshot(res.stdout, cuaPlatform);
    },

    async act(action: CuaAction): Promise<{ ok: boolean; detail: string }> {
      if (hasNul(action.snapshotId)) {
        return { ok: false, detail: "invalid snapshotId: contains NUL byte" };
      }
      const argv = [
        binaryPath,
        "act",
        "--json",
        "--kind",
        action.kind,
        "--snapshot-id",
        action.snapshotId,
      ];
      if (action.token !== undefined) {
        if (hasNul(action.token)) {
          return { ok: false, detail: "invalid token: contains NUL byte" };
        }
        argv.push("--token", action.token);
      }
      if (action.text !== undefined) {
        if (hasNul(action.text)) {
          return { ok: false, detail: "invalid text: contains NUL byte" };
        }
        argv.push("--text", action.text);
      }
      if (action.coords !== undefined) {
        if (!Number.isFinite(action.coords.x) || !Number.isFinite(action.coords.y)) {
          return { ok: false, detail: "invalid coordinates" };
        }
        argv.push("--x", String(action.coords.x), "--y", String(action.coords.y));
      }

      const res = await runner(argv, { timeoutMs, maxBytes });
      if (res.timedOut) {
        return { ok: false, detail: `cua-driver act timed out after ${timeoutMs}ms` };
      }
      if (res.exitCode !== 0) {
        return {
          ok: false,
          detail: res.stderr.trim() || `cua-driver act exited with code ${res.exitCode}`,
        };
      }
      const trimmed = res.stdout.trim();
      if (trimmed) {
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>;
          if (parsed && typeof parsed === "object" && typeof parsed.ok === "boolean") {
            return {
              ok: parsed.ok,
              detail: typeof parsed.detail === "string" ? parsed.detail : parsed.ok ? "ok" : "failed",
            };
          }
        } catch {
          // Non-JSON success output falls through.
        }
      }
      return { ok: true, detail: trimmed || "ok" };
    },
  };
}
