import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ModelInfo, RenderExecutor, RenderOutput, StoryPlan } from "./index.ts";

export interface FfmpegDetection {
  available: boolean;
  path: string | null;
}

export interface FfmpegRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type FfmpegCommandRunner = (
  argv: string[],
  opts: { timeoutMs: number },
) => Promise<FfmpegRunResult>;

export interface FfmpegRenderExecutorOptions {
  /** Directory where rendered MP4 files are written. Defaults to `process.cwd()`. */
  outputDir?: string;
  /** Explicit PATH string to probe for `ffmpeg`. Passing `""` disables lookup. */
  searchPath?: string;
  platform?: NodeJS.Platform;
  /** Maximum render time in milliseconds (default 120_000). */
  timeoutMs?: number;
  /** Frame width in pixels (default 1280). */
  width?: number;
  /** Frame height in pixels (default 720). */
  height?: number;
  /** Frames per second (default 24). */
  fps?: number;
  /** Executor id (default "local-ffmpeg"). */
  id?: string;
  /** Model metadata for licence review gate. */
  model?: ModelInfo;
  /** Optional custom command runner for testing. */
  runner?: FfmpegCommandRunner;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_STDIO_BYTES = 64 * 1024;
const SAFE_JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isExecutable(candidate: string, platform: NodeJS.Platform): boolean {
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
 * Checks whether `ffmpeg` is available in `searchPath` (defaulting to `process.env.PATH`)
 * without executing it. Passing `searchPath = ""` returns `{ available: false, path: null }`.
 */
export function detectFfmpeg(
  searchPath?: string,
  platform: NodeJS.Platform = process.platform,
): FfmpegDetection {
  const rawPath = searchPath !== undefined ? searchPath : (process.env.PATH ?? "");
  if (!rawPath) return { available: false, path: null };

  const delimiter = platform === "win32" ? ";" : ":";
  const dirs = rawPath.split(delimiter).map((d) => d.trim()).filter(Boolean);
  const names = platform === "win32" ? ["ffmpeg.exe", "ffmpeg"] : ["ffmpeg"];

  for (const dir of dirs) {
    if (dir.includes("\0")) continue;
    for (const name of names) {
      const fullPath = join(dir, name);
      if (isExecutable(fullPath, platform)) {
        return { available: true, path: fullPath };
      }
    }
  }
  return { available: false, path: null };
}

async function readCapped(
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

async function defaultFfmpegRunner(
  argv: string[],
  opts: { timeoutMs: number },
): Promise<FfmpegRunResult> {
  const proc = Bun.spawn(argv, {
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
      // Already exited.
    }
  }, opts.timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      readCapped(proc.stdout, DEFAULT_MAX_STDIO_BYTES),
      readCapped(proc.stderr, DEFAULT_MAX_STDIO_BYTES),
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

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function hashAndStatFile(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  const fh = await open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size <= 0) {
      throw new Error("ffmpeg output is missing or empty");
    }
    const hash = createHash("sha256");
    const buf = new Uint8Array(256 * 1024);
    let offset = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
      if (bytesRead === 0) break;
      hash.update(buf.subarray(0, bytesRead));
      offset += bytesRead;
    }
    return { sha256: hash.digest("hex"), sizeBytes: st.size };
  } finally {
    await fh.close();
  }
}

/**
 * Returns a local `RenderExecutor` backed by `ffmpeg` (strictly argv-only, no shell,
 * with strict output path confinement) when `ffmpeg` is installed, or `null` when missing.
 */
export function createFfmpegRenderExecutor(
  opts: FfmpegRenderExecutorOptions = {},
): RenderExecutor | null {
  const platform = opts.platform ?? process.platform;
  const detected = detectFfmpeg(opts.searchPath, platform);
  if (!detected.available || !detected.path) {
    return null;
  }

  const ffmpegPath = detected.path;
  const outputDir = opts.outputDir ?? process.cwd();
  if (typeof outputDir !== "string" || !outputDir.trim() || outputDir.includes("\0")) {
    throw new Error("invalid outputDir");
  }

  const timeoutMs = Math.max(1_000, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const width = Math.max(64, Math.min(3840, Math.floor(opts.width ?? 1280)));
  const height = Math.max(64, Math.min(2160, Math.floor(opts.height ?? 720)));
  const fps = Math.max(1, Math.min(60, Math.floor(opts.fps ?? 24)));
  const runner = opts.runner ?? defaultFfmpegRunner;

  return {
    id: opts.id ?? "local-ffmpeg",
    kind: "local",
    model: opts.model ?? {
      name: "ffmpeg-local",
      licence: "LGPL-2.1-or-later",
      reviewed: true,
    },
    async render(job: { id: string; plan: StoryPlan; captions: string }): Promise<RenderOutput> {
      if (typeof job.id !== "string" || !SAFE_JOB_ID_RE.test(job.id) || job.id.includes("..")) {
        throw new Error(`unsafe job id: ${String(job.id)}`);
      }
      if (!Number.isFinite(job.plan.totalMs) || job.plan.totalMs <= 0) {
        throw new Error("invalid plan duration");
      }

      await mkdir(outputDir, { recursive: true });
      const realRoot = await realpath(outputDir);
      const outPath = resolve(realRoot, `${job.id}.mp4`);
      if (!isInsideRoot(realRoot, outPath) || outPath.includes("\0")) {
        throw new Error("output path escapes outputDir");
      }

      const durationSec = (job.plan.totalMs / 1000).toFixed(3);
      const argv = [
        ffmpegPath,
        "-y",
        "-f",
        "lavfi",
        "-i",
        `color=c=0x111827:s=${width}x${height}:d=${durationSec}:r=${fps}`,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-t",
        durationSec,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        outPath,
      ];

      const res = await runner(argv, { timeoutMs });
      if (res.timedOut) {
        throw new Error(`ffmpeg timed out after ${timeoutMs}ms`);
      }
      if (res.exitCode !== 0) {
        throw new Error(res.stderr.trim() || `ffmpeg exited with code ${res.exitCode}`);
      }

      const { sha256, sizeBytes } = await hashAndStatFile(outPath);
      return {
        path: outPath,
        sha256,
        sizeBytes,
        durationMs: job.plan.totalMs,
      };
    },
  };
}
