// Cross-platform basics shared by every core package: where CAESAR keeps its data, and how to
// turn a bare program name ("claude", "codex") into an argv that actually starts on this OS.
// Pure functions with injectable env/platform/fs so Linux CI can test the Windows branches.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export type Env = Record<string, string | undefined>;
export interface PlatformOptions {
  env?: Env;
  platform?: NodeJS.Platform;
  home?: string;
}

/**
 * Base directory for per-user app data.
 * - `XDG_DATA_HOME` wins on every OS when set (tests and release gates rely on it).
 * - Windows: `%APPDATA%` (roaming), else `%USERPROFILE%\AppData\Roaming`.
 * - Elsewhere: `$HOME/.local/share`. `HOME` is optional; `os.homedir()` is the fallback.
 */
export function dataHome(opts: PlatformOptions = {}): string {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  if (env.XDG_DATA_HOME) return env.XDG_DATA_HOME;
  if (platform === "win32") {
    if (env.APPDATA) return env.APPDATA;
    const profile = env.USERPROFILE || opts.home || homedir();
    return win32.join(profile, "AppData", "Roaming");
  }
  return posix.join(env.HOME || opts.home || homedir(), ".local", "share");
}

/** `<dataHome>/caesar`, the default root for workspaces, chat state, secrets fallback, brain vault. */
export function caesarDataDir(opts: PlatformOptions = {}): string {
  const platform = opts.platform ?? process.platform;
  return (platform === "win32" ? win32 : posix).join(dataHome(opts), "caesar");
}

export class SpawnResolveError extends Error {
  constructor(readonly code: "not_found" | "unsupported_shim", readonly binary: string, message: string) {
    super(message);
  }
}

export interface ResolveOptions extends PlatformOptions {
  /** PATH lookup; defaults to `Bun.which` with the given env's PATH. */
  which?: (name: string, path: string | undefined) => string | null;
  readFile?: (path: string) => string;
  exists?: (path: string) => boolean;
}

const SHIM_EXT = /\.(cmd|bat)$/i;
// npm cmd-shim line: "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
// (older shims use %~dp0 and call node.exe directly)
const SHIM_TARGET = /"%~?dp0%?\\?([^"]+?\.(?:c|m)?js)"/i;

/**
 * Argv to spawn `binary` with `args` on this platform, without ever going through a shell.
 *
 * POSIX: unchanged. Windows: resolve through PATH/PATHEXT. A real `.exe` is used directly.
 * npm installs CLIs like `codex` as `.cmd` batch shims that `CreateProcess` cannot start; running
 * them via `cmd.exe /c` would re-parse every prompt argument as batch syntax (the "BatBadBut"
 * injection class), so instead the shim is read and its JS target run with `node`.
 * Anything else that only resolves to a batch file is refused.
 */
export function resolveSpawnArgv(binary: string, args: readonly string[], opts: ResolveOptions = {}): string[] {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32") return [binary, ...args];
  const env = opts.env ?? process.env;
  const path = env.PATH ?? env.Path;
  const which = opts.which ?? ((name, p) => Bun.which(name, p === undefined ? {} : { PATH: p }));
  const readFile = opts.readFile ?? ((p: string) => readFileSync(p, "utf8"));
  const exists = opts.exists ?? existsSync;

  const resolved = which(binary, path);
  if (!resolved) throw new SpawnResolveError("not_found", binary, `${binary}: not found on PATH`);
  if (!SHIM_EXT.test(resolved)) return [resolved, ...args];

  let target: string | null = null;
  try {
    const m = SHIM_TARGET.exec(readFile(resolved));
    if (m) target = win32.join(win32.dirname(resolved), m[1]!);
  } catch {}
  if (!target || !exists(target)) {
    throw new SpawnResolveError("unsupported_shim", binary,
      `${binary} resolves to a batch file (${resolved}) that is not an npm shim; refusing to run it through cmd.exe`);
  }
  // npm drops node.exe next to the shim for global installs made by a bundled node; prefer it.
  const local = win32.join(win32.dirname(resolved), "node.exe");
  const node = exists(local) ? local : which("node", path);
  if (!node) throw new SpawnResolveError("not_found", "node", `${binary} is an npm shim but node is not on PATH`);
  // version managers (nvm-windows, volta) can expose node itself as a .cmd shim, which CreateProcess cannot start
  if (SHIM_EXT.test(node)) throw new SpawnResolveError("unsupported_shim", "node", `node resolves to a batch file (${node}); put node.exe on PATH`);
  return [node, target, ...args];
}
