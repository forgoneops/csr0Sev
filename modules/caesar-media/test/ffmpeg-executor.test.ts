import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFfmpegRenderExecutor,
  createFileArtifactVerifier,
  detectFfmpeg,
  planStory,
  preview,
  RenderQueue,
  type FfmpegCommandRunner,
  type QueueState,
  type QueueStore,
} from "../src/index.ts";

function buildMp4Box(type: string, payload: Uint8Array): Uint8Array {
  const size = 8 + payload.byteLength;
  const buf = new Uint8Array(size);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, size);
  for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i);
  buf.set(payload, 8);
  return buf;
}

function buildMinimalValidMp4(): Uint8Array {
  const ftyp = buildMp4Box("ftyp", new TextEncoder().encode("isom\x00\x00\x02\x00isommp41"));
  const trak = buildMp4Box("trak", new Uint8Array(16));
  const moov = buildMp4Box("moov", trak);
  const mdat = buildMp4Box("mdat", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  const total = ftyp.byteLength + moov.byteLength + mdat.byteLength;
  const out = new Uint8Array(total);
  out.set(ftyp, 0);
  out.set(moov, ftyp.byteLength);
  out.set(mdat, ftyp.byteLength + moov.byteLength);
  return out;
}

function memoryStore(): QueueStore {
  let state: QueueState | null = null;
  return {
    async load() {
      return state ? structuredClone(state) : null;
    },
    async save(s) {
      state = structuredClone(s);
    },
  };
}

describe("modules/caesar-media ffmpeg-executor", () => {
  let tmp = "";
  let binDir = "";
  let outDir = "";

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "caesar-media-ffmpeg-"));
    binDir = await mkdtemp(join(tmp, "bin-"));
    outDir = await mkdtemp(join(tmp, "out-"));
    const fakeFfmpeg = join(binDir, "ffmpeg");
    await writeFile(fakeFfmpeg, "#!/bin/sh\nexit 0\n", "utf8");
    await chmod(fakeFfmpeg, 0o755);
  });

  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  test("detectFfmpeg and createFfmpegRenderExecutor return unavailable/null when PATH is empty", () => {
    expect(detectFfmpeg("")).toEqual({ available: false, path: null });
    expect(createFfmpegRenderExecutor({ searchPath: "" })).toBeNull();
  });

  test("detectFfmpeg locates executable in searchPath", () => {
    const det = detectFfmpeg(binDir, "linux");
    expect(det).toEqual({ available: true, path: join(binDir, "ffmpeg") });
  });

  test("createFfmpegRenderExecutor invokes argv-only ffmpeg and passes RenderQueue + ArtifactVerifier", async () => {
    const calls: string[][] = [];
    const runner: FfmpegCommandRunner = async (argv) => {
      calls.push(argv);
      const outputPath = argv[argv.length - 1]!;
      await writeFile(outputPath, buildMinimalValidMp4());
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
    };

    const executor = createFfmpegRenderExecutor({
      searchPath: binDir,
      platform: "linux",
      outputDir: outDir,
      width: 640,
      height: 360,
      fps: 24,
      runner,
    });
    expect(executor).not.toBeNull();

    const planned = planStory({
      title: "Morning Run",
      script: "A runner at sunrise.\nNarration: Start the day strong.\nCaption: Sunrise run",
      character: { name: "Alex", look: "blue jacket" },
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    const prev = preview(planned.plan);
    const verifier = createFileArtifactVerifier({ mediaRoot: outDir });
    const queue = new RenderQueue(
      { enabled: true, allowRemote: false, maxAttempts: 2 },
      memoryStore(),
      [executor!],
      { verifier, newId: () => "job-001" },
    );

    await queue.start();
    expect(queue.status().executor).toBe("connected");

    const enq = await queue.enqueue(planned.plan, prev.planHash);
    expect(enq.ok).toBe(true);

    const ran = await queue.runNext();
    expect(ran.ran).toBe(true);
    if (!ran.ran) return;
    expect(ran.job.status).toBe("done");
    expect(ran.job.output?.container).toBe("mp4");
    expect(ran.job.credential?.generator.executorId).toBe("local-ffmpeg");

    expect(calls.length).toBe(1);
    expect(calls[0]![0]).toBe(join(binDir, "ffmpeg"));
    expect(calls[0]![calls[0]!.length - 1]).toBe(join(outDir, "job-001.mp4"));
  });

  test("createFfmpegRenderExecutor rejects path traversal job ids and propagates errors/timeouts", async () => {
    const planned = planStory({
      script: "Scene one.\nNarration: Hello world.",
      character: { name: "Sam", look: "red scarf" },
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    const okExecutor = createFfmpegRenderExecutor({
      searchPath: binDir,
      platform: "linux",
      outputDir: outDir,
      runner: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
    })!;

    await expect(
      okExecutor.render({ id: "../escape", plan: planned.plan, captions: "WEBVTT" }),
    ).rejects.toThrow("unsafe job id");

    await expect(
      okExecutor.render({ id: "sub/job", plan: planned.plan, captions: "WEBVTT" }),
    ).rejects.toThrow("unsafe job id");

    const timeoutExecutor = createFfmpegRenderExecutor({
      searchPath: binDir,
      platform: "linux",
      outputDir: outDir,
      runner: async () => ({ exitCode: -1, stdout: "", stderr: "", timedOut: true }),
    })!;

    await expect(
      timeoutExecutor.render({ id: "job-timeout", plan: planned.plan, captions: "WEBVTT" }),
    ).rejects.toThrow("timed out");
  });
});
