import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// Direct imports, not the core/modules barrel: keeps these suites independent of builtin registration.
import { ModuleHost } from "../../../core/modules/src/host.ts";
import { sha256Hex, validateManifest } from "../../../core/modules/src/manifest.ts";
import { SubprocessModuleSandboxRunner } from "../../../core/modules/src/sandbox.ts";
import {
  captionsVtt, checkMp4Structure, chooseExecutor, createFileArtifactVerifier, DEFAULT_SETTINGS, handle, planStory, preview, recover, RenderQueue, shotDuration, smoke,
  type ArtifactVerifier, type MediaSettings, type QueueState, type RenderExecutor, type StoryPlan,
} from "../src/index.ts";

const dir = resolve(import.meta.dir, "..");
const ON: MediaSettings = { ...DEFAULT_SETTINGS, enabled: true };
const SCRIPT = `A lighthouse on a cliff at dusk. Mira climbs the stairs.
Narration: Every night Mira climbs one hundred steps to light the lamp.

Mira looks out over a stormy sea.
Narration: Tonight a ship is lost in the storm.
Caption: A ship in trouble

The lamp blazes and the ship turns toward the harbour.
Narration: She turns the light, and the ship finds its way home.`;
const CHAR = { name: "Mira", look: "young keeper, yellow raincoat, short black hair" };
// Fixture MP4 built from boxes: ftyp (brand isom), moov containing a trak stream box, and mdat with 8 bytes.
// Structurally valid for the verifier; it is a test fixture, not a playable video, and is only ever written to a temp dir.
const box = (type: string, body: number[] = []) => { const b = new Uint8Array(8 + body.length); new DataView(b.buffer).setUint32(0, b.length); b.set([...type].map(c => c.charCodeAt(0)), 4); b.set(body, 8); return b; };
const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const BRAND = [..."isom"].map(c => c.charCodeAt(0));
const MOOV_WITH_TRAK = box("moov", [...box("trak", [0, 0, 0, 0])]);
const MP4 = cat(box("ftyp", [...BRAND, 0, 0, 0, 0, ...BRAND]), MOOV_WITH_TRAK, box("mdat", [1, 2, 3, 4, 5, 6, 7, 8]));
let media = "", outside = "";
beforeAll(async () => {
  media = await mkdtemp(join(tmpdir(), "caesar-media-root-"));
  outside = await mkdtemp(join(tmpdir(), "caesar-media-outside-"));
  await mkdir(join(media, "renders"));
});
afterAll(async () => { await rm(media, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); });
const verifier = (): ArtifactVerifier => createFileArtifactVerifier({ mediaRoot: media, id: "test-verifier" });
/** Writes `bytes` under the media root and returns the honest claim for it. */
async function fixture(name: string, bytes: Uint8Array = MP4) { await writeFile(join(media, "renders", name), bytes); return { path: `renders/${name}`, sha256: sha256Hex(bytes), sizeBytes: bytes.length }; }
const plan = (): StoryPlan => { const r = planStory({ title: "Keeper", script: SCRIPT, character: CHAR }); if (!r.ok) throw new Error(r.error); return r.plan; };
const exec = (over: Partial<RenderExecutor> = {}): RenderExecutor & { jobs: string[] } => ({
  id: "fixture-local", kind: "local", model: { name: "fixture-video", licence: "Apache-2.0", reviewed: true }, jobs: [],
  // Like a real executor, it writes its output under the media root and reports what it wrote.
  async render(job) { this.jobs.push(job.id); return { ...(await fixture(`${job.id}.mp4`)), durationMs: job.plan.totalMs }; },
  ...over,
});
function memStore() { let s: QueueState | null = null; return { saved: [] as string[], async load() { return s ? structuredClone(s) : null; }, async save(n: QueueState) { s = structuredClone(n); this.saved.push(n.jobs.map(j => j.status).join(",")); } }; }
let ms = Date.parse("2026-12-07T10:00:00Z");
const opts = () => ({ clock: () => new Date(ms += 1000), newId: (() => { let i = 0; return () => `job${++i}`; })() });

describe("manifest and defaults", () => {
  test("manifest valid, checksum matches (re-run sha256sum src/index.ts after editing)", async () => {
    const m = validateManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
    expect(m).toMatchObject({ id: "caesar-media", entry: "src/index.ts", grants: ["ui:panel"] });
    expect(m.sha256).toBe(sha256Hex(await readFile(join(dir, "src/index.ts"))));
  });
  test("off by default, remote off by default, no executor is not_connected", async () => {
    expect(DEFAULT_SETTINGS).toEqual({ enabled: false, allowRemote: false, maxAttempts: 3 });
    const q = new RenderQueue(DEFAULT_SETTINGS, memStore());
    await q.start();
    expect(q.status()).toEqual({ enabled: false, executor: "not_connected", verifier: "not_connected", reason: "not_connected", allowRemote: false });
    expect(await q.enqueue(plan(), plan().planHash)).toEqual({ ok: false, error: "media_off" });
    expect(await q.runNext()).toEqual({ ran: false, reason: "media_off" });
  });
});

describe("B-019 script to shots", () => {
  test("a script produces N shots, all with the same character, narration and captions", () => {
    const p = plan();
    expect(p.shots.length).toBe(3);
    expect(new Set(p.shots.map(s => s.characterRef)).size).toBe(1);
    for (const s of p.shots) expect(s.prompt).toContain("Mira, young keeper, yellow raincoat");
    expect(p.shots.map(s => s.caption)).toEqual(["Every night Mira climbs one hundred steps to light the lamp.", "A ship in trouble", "She turns the light, and the ship finds its way home."]);
    expect(p.shots[1]!.startMs).toBe(p.shots[0]!.durationMs);
    expect(p.totalMs).toBe(p.shots.reduce((n, s) => n + s.durationMs, 0));
    expect(shotDuration("")).toBe(2000);
    expect(shotDuration("w ".repeat(100))).toBe(15000);
    expect(planStory({ script: SCRIPT, character: CHAR }).ok && planStory({ script: SCRIPT, character: { ...CHAR, look: "blue coat" } }))
      .toMatchObject({ ok: true });
  });

  test("bad scripts are refused with a reason", () => {
    expect(planStory({ script: "", character: CHAR })).toEqual({ ok: false, error: "script_required" });
    expect(planStory({ script: "x", character: { name: "M" } })).toEqual({ ok: false, error: "character_required" });
    expect(planStory({ script: "Narration: only words", character: CHAR })).toEqual({ ok: false, error: "shot_1_has_no_picture" });
    expect(planStory({ script: Array.from({ length: 61 }, (_, i) => `shot ${i}`).join("\n\n"), character: CHAR })).toEqual({ ok: false, error: "too_many_shots" });
    expect(planStory({ script: "x".repeat(20_001), character: CHAR })).toEqual({ ok: false, error: "script_too_long" });
  });

  test("preview comes before render and says nothing was rendered; captions are valid WebVTT", () => {
    const pv = preview(plan());
    expect(pv).toMatchObject({ title: "Keeper", shotCount: 3, note: "Preview only: nothing has been rendered." });
    const vtt = captionsVtt(plan());
    // Shot 1 narration has 11 words: 11 / 2.5 words a second = 4.4 s.
    expect(vtt.split("\n").slice(0, 5)).toEqual(["WEBVTT", "", "1", "00:00:00.000 --> 00:00:04.400", "Every night Mira climbs one hundred steps to light the lamp."]);
    expect(vtt).toMatch(/^2\n\d\d:\d\d:\d\d\.\d{3} --> \d\d:\d\d:\d\d\.\d{3}\nA ship in trouble$/m);
    expect(captionsVtt({ shots: [{ ...plan().shots[0]!, caption: "a --> b" }] })).toContain("a -> b");
  });
});

describe("render queue", () => {
  test("a verified render produces an MP4 and a credential built from what was checked on disk", async () => {
    const e = exec();
    const q = new RenderQueue(ON, memStore(), [e], { ...opts(), verifier: verifier() });
    await q.start();
    expect(q.status()).toMatchObject({ executor: "connected", verifier: "connected", reason: null });
    const p = plan();
    const id = (await q.enqueue(p, preview(p).planHash) as { id: string }).id;
    const r = await q.runNext();
    expect(r.ran && r.job.status).toBe("done");
    const job = q.get(id)!;
    const real = join(media, "renders", `${id}.mp4`);
    expect(job.output).toEqual({ path: real, sha256: sha256Hex(MP4), sizeBytes: MP4.length, container: "mp4", boxes: ["ftyp", "moov", "mdat"], verifiedBy: "test-verifier", claimedDurationMs: p.totalMs });
    expect(job.credential).toMatchObject({
      format: "caesar-content-credential/1", claim: "ai_generated",
      asset: { path: real, container: "mp4", sha256: sha256Hex(MP4), sizeBytes: MP4.length, verifiedBy: "test-verifier", claimedDurationMs: p.totalMs },
      source: { planHash: p.planHash, shots: 3, characterRef: p.character.ref, captions: "webvtt" },
      generator: { executorId: "fixture-local", kind: "local", model: { name: "fixture-video", licence: "Apache-2.0" } },
      signature: null,
    });
    expect(q.view()[0]).toMatchObject({ status: "done", hasCredential: true, output: real });
    expect(await q.runNext()).toEqual({ ran: false, reason: "queue_empty" });
  });

  test("no verifier: the executor is never called, the job waits, no credential from claims", async () => {
    const e = exec();
    const q = new RenderQueue(ON, memStore(), [e], opts());
    await q.start();
    expect(q.status()).toMatchObject({ executor: "connected", verifier: "not_connected", reason: "verifier_not_connected" });
    await q.enqueue(plan(), plan().planHash);
    expect(await q.runNext()).toEqual({ ran: false, reason: "verifier_not_connected" });
    expect(e.jobs).toEqual([]);
    expect(q.view()[0]).toMatchObject({ status: "queued", waiting: "verifier_not_connected", output: null, hasCredential: false });
  });

  test("executor claims that do not match the file are refused: no done, no credential", async () => {
    const lie = (over: Record<string, unknown>) => exec({ async render(job) { return { ...(await fixture(`${job.id}.mp4`)), durationMs: 1000, ...over }; } });
    const cases: [Record<string, unknown>, string][] = [
      [{ sha256: sha256Hex("something else") }, "sha256_mismatch"],
      [{ sizeBytes: MP4.length + 1 }, "size_mismatch"],
      [{ path: "renders/never-written.mp4" }, "file_missing"],
      [{ path: "../../etc/passwd" }, "path_outside_media_root"],
      [{ header: new Uint8Array(12) }, ""], // a claimed header is ignored either way
    ];
    for (const [over, reason] of cases) {
      const q = new RenderQueue({ ...ON, maxAttempts: 1 }, memStore(), [lie(over)], { ...opts(), verifier: verifier() });
      await q.start();
      await q.enqueue(plan(), plan().planHash);
      const r = await q.runNext();
      if (!reason) { expect(r.ran && r.job.status).toBe("done"); continue; }
      expect(r.ran && r.job).toMatchObject({ status: "failed", error: `output not verified: ${reason}`, output: null, credential: null });
    }
    const throwing: ArtifactVerifier = { id: "boom", async verify() { throw new Error("disk gone"); } };
    const q = new RenderQueue({ ...ON, maxAttempts: 1 }, memStore(), [exec()], { ...opts(), verifier: throwing });
    await q.start();
    await q.enqueue(plan(), plan().planHash);
    expect((await q.runNext() as { job: object }).job).toMatchObject({ status: "failed", error: "output not verified: disk gone", credential: null });
  });

  test("no preview, a changed plan, or no executor: nothing renders and nothing claims to", async () => {
    const q = new RenderQueue(ON, memStore(), [], { ...opts(), verifier: verifier() });
    await q.start();
    const p = plan();
    expect(await q.enqueue(p, "0".repeat(64))).toEqual({ ok: false, error: "preview_required" });
    expect(await q.enqueue({ ...p, shots: p.shots.slice(1) }, p.planHash)).toEqual({ ok: false, error: "plan_changed" });
    await q.enqueue(p, p.planHash);
    expect(await q.runNext()).toEqual({ ran: false, reason: "not_connected" });
    expect(q.view()[0]).toMatchObject({ status: "queued", waiting: "not_connected", output: null, hasCredential: false });
  });

  test("licence review is a gate; remote rendering needs the owner's allow", () => {
    const unreviewed = exec({ model: { name: "m", licence: "unknown", reviewed: false } });
    expect(chooseExecutor([unreviewed], ON)).toEqual({ ok: false, reason: "model_not_reviewed" });
    expect(chooseExecutor([exec({ model: { name: "m", licence: " ", reviewed: true } })], ON)).toEqual({ ok: false, reason: "model_not_reviewed" });
    const remote = exec({ id: "cloud", kind: "remote" });
    expect(chooseExecutor([remote], ON)).toEqual({ ok: false, reason: "remote_not_allowed" });
    expect(chooseExecutor([remote], { ...ON, allowRemote: true })).toMatchObject({ ok: true, executor: { id: "cloud" } });
    expect(chooseExecutor([remote, unreviewed, exec()], { ...ON, allowRemote: true })).toMatchObject({ ok: true, executor: { id: "fixture-local" } });
  });

  test("the queue survives a restart: an interrupted render goes back to queued, never to done", async () => {
    const store = memStore();
    const hang = exec({ render: () => new Promise(() => {}) }); // the app "dies" mid-render
    const q1 = new RenderQueue(ON, store, [hang], { ...opts(), verifier: verifier() });
    await q1.start();
    const p = plan();
    await q1.enqueue(p, p.planHash);
    void q1.runNext();
    await Bun.sleep(10);
    expect(store.saved.at(-1)).toBe("rendering");
    const q2 = new RenderQueue(ON, store, [exec()], { ...opts(), verifier: verifier() });
    expect(await q2.start()).toEqual(["job1"]);
    expect(q2.view()[0]).toMatchObject({ status: "queued", waiting: "interrupted by a restart", attempts: 1 });
    const r = await q2.runNext();
    expect(r.ran && [r.job.status, r.job.attempts]).toEqual(["done", 2]);
  });

  test("render errors are retried then failed", async () => {
    const q = new RenderQueue({ ...ON, maxAttempts: 2 }, memStore(), [exec({ async render() { throw new Error("GPU out of memory"); } })], { ...opts(), verifier: verifier() });
    await q.start();
    await q.enqueue(plan(), plan().planHash);
    expect((await q.runNext() as { job: object }).job).toMatchObject({ status: "queued", error: "render failed: GPU out of memory" });
    expect((await q.runNext() as { job: object }).job).toMatchObject({ status: "failed", credential: null });
  });

  test("cancel stops queued jobs only", async () => {
    const q = new RenderQueue(ON, memStore(), [], opts());
    await q.start();
    const id = (await q.enqueue(plan(), plan().planHash) as { id: string }).id;
    expect(await q.cancel(id)).toBe(true);
    expect(await q.cancel(id)).toBe(false);
    expect(await q.runNext()).toEqual({ ran: false, reason: "queue_empty" });
  });
});

describe("host artifact verifier", () => {
  test("valid fixture: real path, actual size, actual hash, MP4 boxes", async () => {
    const c = await fixture("ok.mp4");
    expect(await verifier().verify(c)).toEqual({ ok: true, artifact: { path: join(media, "renders/ok.mp4"), sha256: sha256Hex(MP4), sizeBytes: MP4.length, container: "mp4", boxes: ["ftyp", "moov", "mdat"] } });
    // An absolute path inside the root is fine too.
    expect((await verifier().verify({ ...c, path: join(media, "renders/ok.mp4") })).ok).toBe(true);
  });

  test("missing file, folder, and bad claims", async () => {
    const c = await fixture("present.mp4");
    expect(await verifier().verify({ ...c, path: "renders/missing.mp4" })).toEqual({ ok: false, reason: "file_missing" });
    expect(await verifier().verify({ ...c, path: "renders" })).toEqual({ ok: false, reason: "not_a_regular_file" });
    expect(await verifier().verify({ ...c, sha256: "abc" })).toEqual({ ok: false, reason: "bad_claimed_hash" });
    expect(await verifier().verify({ ...c, sizeBytes: 0 })).toEqual({ ok: false, reason: "bad_claimed_size" });
    expect(await createFileArtifactVerifier({ mediaRoot: join(media, "nope") }).verify(c)).toEqual({ ok: false, reason: "media_root_missing" });
  });

  test("path escape and symlinks are refused", async () => {
    await writeFile(join(outside, "real.mp4"), MP4);
    const honest = { sha256: sha256Hex(MP4), sizeBytes: MP4.length };
    for (const path of ["../" + outside.split("/").pop() + "/real.mp4", join(outside, "real.mp4"), "renders/../../x.mp4", ".", ""]) {
      const r = await verifier().verify({ ...honest, path });
      expect({ path, ok: r.ok }).toEqual({ path, ok: false });
    }
    await symlink(join(outside, "real.mp4"), join(media, "renders", "link-out.mp4"));
    expect(await verifier().verify({ ...honest, path: "renders/link-out.mp4" })).toEqual({ ok: false, reason: "symlink_refused" });
    await writeFile(join(media, "renders", "inside.mp4"), MP4);
    await symlink(join(media, "renders", "inside.mp4"), join(media, "renders", "link-in.mp4"));
    expect(await verifier().verify({ ...honest, path: "renders/link-in.mp4" })).toEqual({ ok: false, reason: "symlink_refused" });
    // A symlinked folder whose real place is outside the root.
    await symlink(outside, join(media, "escape-dir"));
    expect(await verifier().verify({ ...honest, path: "escape-dir/real.mp4" })).toEqual({ ok: false, reason: "path_outside_media_root" });
  });

  test("hash and size mismatch", async () => {
    const c = await fixture("swapped.mp4");
    await writeFile(join(media, "renders", "swapped.mp4"), cat(MP4.subarray(0, MP4.length - 1), new Uint8Array([9])));
    expect(await verifier().verify(c)).toEqual({ ok: false, reason: "sha256_mismatch" });
    expect(await verifier().verify({ ...c, sizeBytes: c.sizeBytes + 5 })).toEqual({ ok: false, reason: "size_mismatch" });
  });

  test("malformed MP4 files are refused", async () => {
    const cases: [string, Uint8Array, string][] = [
      ["not-mp4", new TextEncoder().encode("this is plain text, not a video file at all"), "mp4_box_past_end_of_file"],
      ["ftyp-only", box("ftyp", [...BRAND, 0, 0, 0, 0]), "mp4_no_moov"],
      ["moov-first", cat(MOOV_WITH_TRAK, box("ftyp", [...BRAND, 0, 0, 0, 0]), box("mdat", [1])), "mp4_no_ftyp_first"],
      ["no-moov", cat(box("ftyp", [...BRAND, 0, 0, 0, 0]), box("mdat", [1])), "mp4_no_moov"],
      ["empty-moov-no-trak", cat(box("ftyp", [...BRAND, 0, 0, 0, 0]), box("moov"), box("mdat", [1])), "mp4_no_trak_in_moov"],
      ["moov-no-trak", cat(box("ftyp", [...BRAND, 0, 0, 0, 0]), box("moov", [...box("mvhd", [0, 0, 0, 0])]), box("mdat", [1])), "mp4_no_trak_in_moov"],
      ["no-mdat", cat(box("ftyp", [...BRAND, 0, 0, 0, 0]), MOOV_WITH_TRAK), "mp4_no_mdat"],
      ["short-ftyp", cat(box("ftyp"), MOOV_WITH_TRAK, box("mdat")), "mp4_ftyp_too_short"],
      ["truncated", MP4.subarray(0, MP4.length - 3), "mp4_box_past_end_of_file"],
      ["trailing", cat(MP4, new Uint8Array([0, 0, 0])), "mp4_truncated_box_header"],
      ["bad-type", cat(box("ftyp", [...BRAND, 0, 0, 0, 0]), box("mo\u0001v"), box("mdat")), "mp4_bad_box_type"],
    ];
    for (const [name, bytes, reason] of cases) {
      const c = await fixture(`${name}.mp4`, bytes);
      expect({ name, r: await verifier().verify(c) }).toEqual({ name, r: { ok: false, reason } });
    }
    // 64-bit box sizes and a final size-0 box ("to end of file") are valid.
    const big = new Uint8Array(16 + 4); const dv = new DataView(big.buffer); dv.setUint32(0, 1); big.set([..."mdat"].map(c => c.charCodeAt(0)), 4); dv.setBigUint64(8, BigInt(big.length));
    const toEnd = box("free", [1, 2]); new DataView(toEnd.buffer).setUint32(0, 0);
    const ok = cat(box("ftyp", [...BRAND, 0, 0, 0, 0]), MOOV_WITH_TRAK, big, toEnd);
    const read = async (pos: number, len: number) => ok.subarray(pos, pos + len);
    expect(await checkMp4Structure(read, ok.length)).toEqual({ ok: true, boxes: ["ftyp", "moov", "mdat", "free"] });
  });
});

describe("module entry and sandbox", () => {
  test("handle never throws; recover works on stored queue JSON", () => {
    expect(handle("status", { settings: { enabled: true } })).toEqual({ ok: true, status: { enabled: true, executor: "not_connected", verifier: "not_connected", reason: "not_connected", allowRemote: false } });
    expect(handle("status", { settings: { allowRemote: "yes" } })).toEqual({ ok: false, errors: ["allowRemote"] });
    expect(handle("preview", { script: SCRIPT, character: CHAR })).toMatchObject({ ok: true, preview: { shotCount: 3 } });
    const p = plan();
    const q = { v: 1, jobs: [{ id: "j", plan: p, status: "rendering", attempts: 1, createdAt: "", updatedAt: "", waiting: null, error: null, executor: null, output: null, credential: null }, { junk: true }] };
    expect(handle("recover", { queue: q, now: "2026-12-07T12:00:00Z" })).toMatchObject({ ok: true, recovered: ["j"], queue: { jobs: [{ status: "queued" }] } });
    expect(recover({ v: 1, jobs: [] }, "x").recovered).toEqual([]);
    expect(handle("recover", { queue: q, now: "never" })).toEqual({ ok: false, error: "invalid_time" });
    expect(handle("nope", {})).toEqual({ ok: false, error: "unknown_action", action: "nope" });
    expect(smoke()).toBe(true);
  });

  let tmp = "";
  beforeAll(async () => { tmp = await mkdtemp(join(tmpdir(), "caesar-media-")); });
  afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });
  test("installs in the real sandbox and previews a script", async () => {
    const host = new ModuleHost({ stateFile: join(tmp, "m.json"), runner: new SubprocessModuleSandboxRunner({ timeoutMs: 10_000 }) });
    expect((await host.install(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")), dir)).ok).toBe(true);
    expect(await host.invoke("caesar-media", "preview", { script: SCRIPT, character: CHAR }, "ui:panel")).toMatchObject({ ok: true, result: { ok: true, preview: { shotCount: 3, note: "Preview only: nothing has been rendered." } } });
    expect(await host.invoke("caesar-media", "status", {}, "ui:panel")).toMatchObject({ ok: true, result: { status: { executor: "not_connected", enabled: false } } });
  }, 60_000);
});
