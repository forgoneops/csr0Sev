// caesar-media (B-019): video stories from a script. Shots with the same character, narration,
// captions, a preview before any render, a render queue that survives a restart, an optional remote
// render, MP4 output and a content-credential record. Written from the capability row only.
//
// Off by default. This module renders nothing itself and downloads no model: rendering happens only in
// an injected executor, and with none connected the queue says not_connected and the job waits. A
// model whose licence has not been reviewed is refused (the review is a gate, not a warning). Remote
// rendering is off until the owner allows it. Self-contained: only this file is checksummed.
import { createHash } from "node:crypto";
import { constants as FS } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export type Lang = "en" | "pl";
const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);

export interface MediaSettings { enabled: boolean; allowRemote: boolean; maxAttempts: number }
export const DEFAULT_SETTINGS: MediaSettings = { enabled: false, allowRemote: false, maxAttempts: 3 };

// ---------- script to shots ----------

export interface Character { name: string; look: string }
export interface Shot { n: number; visual: string; narration: string; caption: string; startMs: number; durationMs: number; characterRef: string; prompt: string }
export interface StoryPlan { title: string; scriptSha256: string; character: Character & { ref: string }; shots: Shot[]; totalMs: number; planHash: string }

const MAX_SCRIPT = 20_000, MAX_SHOTS = 60;
const clean = (s: string, max: number) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
/** About 2.5 spoken words a second, never under 2 s or over 15 s. */
export const shotDuration = (narration: string) => Math.min(15_000, Math.max(2_000, Math.round((narration.split(/\s+/).filter(Boolean).length / 2.5) * 1000)));

/**
 * Script format: shots are separated by a blank line. In a shot, a line starting "Narration:" is
 * spoken, "Caption:" is shown on screen (default: the narration), every other line describes the
 * picture. Every shot carries the same character reference so the executor keeps one character.
 */
export function planStory(input: { title?: unknown; script: unknown; character: unknown }): { ok: true; plan: StoryPlan } | { ok: false; error: string } {
  if (typeof input.script !== "string" || !input.script.trim()) return { ok: false, error: "script_required" };
  if (input.script.length > MAX_SCRIPT) return { ok: false, error: "script_too_long" };
  const c = obj(input.character);
  const name = typeof c?.name === "string" ? clean(c.name, 60) : "", look = typeof c?.look === "string" ? clean(c.look, 400) : "";
  if (!name || !look) return { ok: false, error: "character_required" };
  const ref = sha(JSON.stringify([name, look])).slice(0, 16);
  const blocks = input.script.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  if (blocks.length > MAX_SHOTS) return { ok: false, error: "too_many_shots" };
  const shots: Shot[] = [];
  let at = 0;
  for (const [i, block] of blocks.entries()) {
    let narration = "", caption = "";
    const visual: string[] = [];
    for (const line of block.split("\n")) {
      const m = /^\s*(narration|caption)\s*:\s*(.*)$/i.exec(line);
      if (m) { if (m[1]!.toLowerCase() === "narration") narration = clean(m[2]!, 600); else caption = clean(m[2]!, 120); }
      else if (line.trim()) visual.push(clean(line, 400));
    }
    const v = visual.join(" ").slice(0, 600);
    if (!v) return { ok: false, error: `shot_${i + 1}_has_no_picture` };
    const durationMs = shotDuration(narration);
    shots.push({ n: i + 1, visual: v, narration, caption: caption || narration.slice(0, 120), startMs: at, durationMs, characterRef: ref, prompt: `${v} Main character, same in every shot: ${name}, ${look}.` });
    at += durationMs;
  }
  const title = typeof input.title === "string" && input.title.trim() ? clean(input.title, 120) : shots[0]!.visual.slice(0, 60);
  const body = { title, scriptSha256: sha(input.script), character: { name, look, ref }, shots, totalMs: at };
  return { ok: true, plan: { ...body, planHash: sha(JSON.stringify(body)) } };
}

/** WebVTT captions timed to the shots. */
export function captionsVtt(plan: Pick<StoryPlan, "shots">): string {
  const t = (ms: number) => `${String(Math.floor(ms / 3_600_000)).padStart(2, "0")}:${String(Math.floor(ms / 60_000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
  const cues = plan.shots.filter(s => s.caption).map(s => `${s.n}\n${t(s.startMs)} --> ${t(s.startMs + s.durationMs)}\n${s.caption.replace(/-->/g, "->")}`);
  return ["WEBVTT", "", ...cues.flatMap(c => [c, ""])].join("\n");
}

export interface Preview { planHash: string; title: string; totalMs: number; shotCount: number; character: StoryPlan["character"]; storyboard: { n: number; visual: string; caption: string; startMs: number; durationMs: number }[]; captions: string; note: string }
/** What the owner sees before any render. Rendering requires this preview's planHash. */
export function preview(plan: StoryPlan): Preview {
  return {
    planHash: plan.planHash, title: plan.title, totalMs: plan.totalMs, shotCount: plan.shots.length, character: plan.character,
    storyboard: plan.shots.map(s => ({ n: s.n, visual: s.visual, caption: s.caption, startMs: s.startMs, durationMs: s.durationMs })),
    captions: captionsVtt(plan), note: "Preview only: nothing has been rendered.",
  };
}

// ---------- executors (injected) ----------

export interface ModelInfo { name: string; licence: string; reviewed: boolean }
/** What an executor CLAIMS it produced. Never trusted on its own: see ArtifactVerifier. */
export interface RenderOutput { path: string; sha256: string; sizeBytes: number; durationMs: number; header?: Uint8Array }
export interface RenderExecutor { id: string; kind: "local" | "remote"; model: ModelInfo; render(job: { id: string; plan: StoryPlan; captions: string }): Promise<RenderOutput> }

/** Picks a usable executor: a local one first; remote only when allowed; never an unreviewed model. */
export function chooseExecutor(executors: RenderExecutor[], s: MediaSettings): { ok: true; executor: RenderExecutor } | { ok: false; reason: "not_connected" | "remote_not_allowed" | "model_not_reviewed" } {
  if (!executors.length) return { ok: false, reason: "not_connected" };
  const reviewed = executors.filter(e => e.model?.reviewed === true && typeof e.model.licence === "string" && e.model.licence.trim());
  if (!reviewed.length) return { ok: false, reason: "model_not_reviewed" };
  const local = reviewed.find(e => e.kind === "local");
  if (local) return { ok: true, executor: local };
  return s.allowRemote ? { ok: true, executor: reviewed[0]! } : { ok: false, reason: "remote_not_allowed" };
}

// ---------- artifact verification (host side) ----------

/** What the host checked on disk. Only these values reach a done job or a credential. */
export interface VerifiedArtifact { path: string; sha256: string; sizeBytes: number; container: "mp4"; boxes: string[] }
export type VerifyResult = { ok: true; artifact: VerifiedArtifact } | { ok: false; reason: string };
/** Injected by the host. Confirms a claimed output is a real, allowed, intact MP4 file. */
export interface ArtifactVerifier { id: string; verify(claim: { path: string; sha256: string; sizeBytes: number }): Promise<VerifyResult> }

const BOX_TYPE = /^[\x20-\x7e]{4}$/;
/**
 * Walks the top-level MP4 boxes and inspects children of "moov". Valid means: the first box is "ftyp"
 * with a brand, every box size is sane and inside the file, the boxes end exactly at the end of the
 * file, both "moov" (containing at least one "trak" media stream box) and "mdat" (the media) are present.
 */
export async function checkMp4Structure(read: (pos: number, len: number) => Promise<Uint8Array>, size: number): Promise<{ ok: true; boxes: string[] } | { ok: false; reason: string }> {
  const boxes: string[] = [];
  let pos = 0;
  let hasTrakInMoov = false;
  while (pos < size) {
    if (boxes.length >= 10_000) return { ok: false, reason: "mp4_too_many_boxes" };
    if (size - pos < 8) return { ok: false, reason: "mp4_truncated_box_header" };
    const h = await read(pos, Math.min(16, size - pos));
    const dv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    let boxSize = dv.getUint32(0);
    const type = String.fromCharCode(h[4]!, h[5]!, h[6]!, h[7]!);
    if (!BOX_TYPE.test(type)) return { ok: false, reason: "mp4_bad_box_type" };
    let headerLen = 8;
    if (boxSize === 1) {
      if (h.length < 16) return { ok: false, reason: "mp4_truncated_box_header" };
      const big = dv.getBigUint64(8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, reason: "mp4_box_too_large" };
      boxSize = Number(big); headerLen = 16;
    } else if (boxSize === 0) boxSize = size - pos; // runs to the end of the file
    if (boxSize < headerLen) return { ok: false, reason: "mp4_bad_box_size" };
    if (pos + boxSize > size) return { ok: false, reason: "mp4_box_past_end_of_file" };
    if (boxes.length === 0) {
      if (type !== "ftyp") return { ok: false, reason: "mp4_no_ftyp_first" };
      if (boxSize < headerLen + 8) return { ok: false, reason: "mp4_ftyp_too_short" };
    }
    if (type === "moov") {
      let cPos = pos + headerLen;
      const cEnd = pos + boxSize;
      let childCount = 0;
      while (cPos < cEnd) {
        if (++childCount > 10_000) return { ok: false, reason: "mp4_too_many_boxes" };
        if (cEnd - cPos < 8) return { ok: false, reason: "mp4_malformed_moov_child" };
        const ch = await read(cPos, Math.min(16, cEnd - cPos));
        const cdv = new DataView(ch.buffer, ch.byteOffset, ch.byteLength);
        let cSize = cdv.getUint32(0);
        const cType = String.fromCharCode(ch[4]!, ch[5]!, ch[6]!, ch[7]!);
        if (!BOX_TYPE.test(cType)) return { ok: false, reason: "mp4_malformed_moov_child" };
        let cHeader = 8;
        if (cSize === 1) {
          if (ch.length < 16) return { ok: false, reason: "mp4_malformed_moov_child" };
          const big = cdv.getBigUint64(8);
          if (big > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, reason: "mp4_box_too_large" };
          cSize = Number(big); cHeader = 16;
        } else if (cSize === 0) cSize = cEnd - cPos;
        if (cSize < cHeader || cPos + cSize > cEnd) return { ok: false, reason: "mp4_malformed_moov_child" };
        if (cType === "trak") hasTrakInMoov = true;
        cPos += cSize;
      }
    }
    boxes.push(type);
    pos += boxSize;
  }
  if (!boxes.includes("moov")) return { ok: false, reason: "mp4_no_moov" };
  if (!hasTrakInMoov) return { ok: false, reason: "mp4_no_trak_in_moov" };
  if (!boxes.includes("mdat")) return { ok: false, reason: "mp4_no_mdat" };
  return { ok: true, boxes };
}

const inside = (root: string, p: string) => { const r = relative(root, p); return r !== "" && !r.startsWith("..") && !isAbsolute(r); };

/**
 * Reference host verifier for files on this machine. A claimed path (relative to mediaRoot, or
 * absolute) passes only if: no symlink at the end, its real path is inside the real mediaRoot (so no
 * escape through '..' or a symlinked folder), it is a regular file, and the bytes actually read match
 * the claimed size and SHA-256 and form a valid MP4. The file is opened once with O_NOFOLLOW and
 * checked to be the same file that was resolved.
 */
export function createFileArtifactVerifier(opts: { mediaRoot: string; maxBytes?: number; id?: string }): ArtifactVerifier {
  const maxBytes = opts.maxBytes ?? 16 * 1024 ** 3;
  return {
    id: opts.id ?? "file-verifier",
    async verify(claim) {
      if (!claim || typeof claim.path !== "string" || !claim.path || claim.path.includes("\0")) return { ok: false, reason: "bad_path" };
      if (typeof claim.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(claim.sha256)) return { ok: false, reason: "bad_claimed_hash" };
      if (!Number.isSafeInteger(claim.sizeBytes) || claim.sizeBytes <= 0) return { ok: false, reason: "bad_claimed_size" };
      let root: string;
      try { root = await realpath(opts.mediaRoot); } catch { return { ok: false, reason: "media_root_missing" }; }
      const asked = resolve(root, claim.path);
      if (!inside(root, asked)) return { ok: false, reason: "path_outside_media_root" };
      let link;
      try { link = await lstat(asked); } catch { return { ok: false, reason: "file_missing" }; }
      if (link.isSymbolicLink()) return { ok: false, reason: "symlink_refused" };
      let real: string;
      try { real = await realpath(asked); } catch { return { ok: false, reason: "file_missing" }; }
      if (!inside(root, real)) return { ok: false, reason: "path_outside_media_root" };
      let fh;
      try { fh = await open(real, FS.O_RDONLY | FS.O_NOFOLLOW); } catch { return { ok: false, reason: "cannot_open" }; }
      try {
        const st = await fh.stat();
        if (!st.isFile()) return { ok: false, reason: "not_a_regular_file" };
        // The opened file must be the one that was checked (guards a swap between checks).
        const again = await stat(real);
        if (again.ino !== st.ino || again.dev !== st.dev) return { ok: false, reason: "file_changed_during_check" };
        if (st.size > maxBytes) return { ok: false, reason: "file_too_large" };
        if (st.size !== claim.sizeBytes) return { ok: false, reason: "size_mismatch" };
        const hash = createHash("sha256"), buf = new Uint8Array(1024 * 1024);
        let total = 0;
        for (;;) {
          const { bytesRead } = await fh.read(buf, 0, buf.length, total);
          if (bytesRead === 0) break;
          hash.update(buf.subarray(0, bytesRead)); total += bytesRead;
        }
        if (total !== st.size) return { ok: false, reason: "file_changed_during_check" };
        const actual = hash.digest("hex");
        if (actual !== claim.sha256) return { ok: false, reason: "sha256_mismatch" };
        const read = async (pos: number, len: number) => { const b = new Uint8Array(len); const { bytesRead } = await fh!.read(b, 0, len, pos); return b.subarray(0, bytesRead); };
        const mp4 = await checkMp4Structure(read, st.size);
        if (!mp4.ok) return mp4;
        return { ok: true, artifact: { path: real, sha256: actual, sizeBytes: st.size, container: "mp4", boxes: mp4.boxes } };
      } finally { await fh.close(); }
    },
  };
}

/** Quick header test for previews only. Never enough to call a render done; see ArtifactVerifier. */
export const looksLikeMp4 = (h: Uint8Array) => h.length >= 12 && h[4] === 0x66 && h[5] === 0x74 && h[6] === 0x79 && h[7] === 0x70;

// ---------- content credential ----------

export interface ContentCredential {
  format: "caesar-content-credential/1";
  claim: "ai_generated";
  createdAt: string;
  /** path, sha256 and sizeBytes come from the host verifier; durationMs is what the executor reported. */
  asset: { path: string; sha256: string; sizeBytes: number; container: "mp4"; verifiedBy: string; claimedDurationMs: number };
  source: { scriptSha256: string; planHash: string; shots: number; characterRef: string; captions: "webvtt" };
  generator: { executorId: string; kind: "local" | "remote"; model: { name: string; licence: string } };
  signature: null;
  note: string;
}
function credential(job: RenderJob, a: VerifiedArtifact, verifierId: string, claimedDurationMs: number, e: RenderExecutor, at: string): ContentCredential {
  return {
    format: "caesar-content-credential/1", claim: "ai_generated", createdAt: at,
    asset: { path: a.path, sha256: a.sha256, sizeBytes: a.sizeBytes, container: "mp4", verifiedBy: verifierId, claimedDurationMs },
    source: { scriptSha256: job.plan.scriptSha256, planHash: job.plan.planHash, shots: job.plan.shots.length, characterRef: job.plan.character.ref, captions: "webvtt" },
    generator: { executorId: e.id, kind: e.kind, model: { name: e.model.name, licence: e.model.licence } },
    signature: null,
    note: "Unsigned sidecar record; it is not embedded in the file. Signing needs a key held by the host.",
  };
}

// ---------- render queue ----------

export type JobStatus = "queued" | "rendering" | "done" | "failed" | "cancelled";
export interface RenderJob {
  id: string; plan: StoryPlan; status: JobStatus; attempts: number; createdAt: string; updatedAt: string;
  waiting: string | null; error: string | null; executor: { id: string; kind: "local" | "remote" } | null;
  output: (VerifiedArtifact & { verifiedBy: string; claimedDurationMs: number }) | null; credential: ContentCredential | null;
}
export interface QueueState { v: 1; jobs: RenderJob[] }
export interface QueueStore { load(): Promise<QueueState | null>; save(s: QueueState): Promise<void> }

export function parseQueue(raw: unknown): QueueState {
  const q = obj(raw);
  if (!q || q.v !== 1 || !Array.isArray(q.jobs)) return { v: 1, jobs: [] };
  const STAT = ["queued", "rendering", "done", "failed", "cancelled"];
  return { v: 1, jobs: q.jobs.filter(j => { const o = obj(j); return o && typeof o.id === "string" && STAT.includes(o.status as string) && obj(o.plan) && Number.isInteger(o.attempts); }) as RenderJob[] };
}

/** After a restart, a job that was rendering did not finish: it goes back to the queue, never to done. */
export function recover(q: QueueState, now: string): { state: QueueState; recovered: string[] } {
  const recovered: string[] = [];
  const jobs = q.jobs.map(j => {
    if (j.status !== "rendering") return j;
    recovered.push(j.id);
    return { ...j, status: "queued" as const, waiting: "interrupted by a restart", updatedAt: now };
  });
  return { state: { v: 1, jobs }, recovered };
}

export interface QueueRow { id: string; title: string; status: JobStatus; attempts: number; waiting: string | null; error: string | null; shots: number; totalMs: number; output: string | null; hasCredential: boolean }
export const queueView = (q: QueueState): QueueRow[] => q.jobs.map(j => ({ id: j.id, title: j.plan.title, status: j.status, attempts: j.attempts, waiting: j.waiting, error: j.error, shots: j.plan.shots.length, totalMs: j.plan.totalMs, output: j.output?.path ?? null, hasCredential: j.credential !== null }));

export class RenderQueue {
  private state: QueueState = { v: 1, jobs: [] };
  private loaded = false;
  private readonly clock: () => Date;
  private readonly newId: () => string;
  private readonly verifier: ArtifactVerifier | null;
  constructor(private settings: MediaSettings, private readonly store: QueueStore, private readonly executors: RenderExecutor[] = [], opts: { clock?: () => Date; newId?: () => string; verifier?: ArtifactVerifier } = {}) {
    this.verifier = opts.verifier ?? null;
    this.clock = opts.clock ?? (() => new Date());
    this.newId = opts.newId ?? (() => crypto.randomUUID());
  }
  private now() { return this.clock().toISOString(); }
  private async save() { await this.store.save(this.state); }

  /** Load after a (re)start. Interrupted renders go back to the queue. */
  async start(): Promise<string[]> {
    const r = recover(parseQueue(await this.store.load()), this.now());
    this.state = r.state; this.loaded = true;
    if (r.recovered.length) await this.save();
    return r.recovered;
  }
  private need() { if (!this.loaded) throw new Error("call start() first"); }

  status(): { enabled: boolean; executor: "connected" | "not_connected"; verifier: "connected" | "not_connected"; reason: string | null; allowRemote: boolean } {
    const c = chooseExecutor(this.executors, this.settings);
    const reason = !c.ok ? c.reason : this.verifier ? null : "verifier_not_connected";
    return { enabled: this.settings.enabled, executor: c.ok ? "connected" : "not_connected", verifier: this.verifier ? "connected" : "not_connected", reason, allowRemote: this.settings.allowRemote };
  }

  /** Only a plan whose preview the owner saw (same planHash) can be queued. */
  async enqueue(plan: StoryPlan, previewHash: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    this.need();
    if (!this.settings.enabled) return { ok: false, error: "media_off" };
    const { planHash, ...body } = plan;
    if (sha(JSON.stringify(body)) !== planHash) return { ok: false, error: "plan_changed" };
    if (previewHash !== planHash) return { ok: false, error: "preview_required" };
    const now = this.now(), id = this.newId();
    this.state.jobs.push({ id, plan, status: "queued", attempts: 0, createdAt: now, updatedAt: now, waiting: null, error: null, executor: null, output: null, credential: null });
    await this.save();
    return { ok: true, id };
  }

  async cancel(id: string): Promise<boolean> {
    this.need();
    const j = this.state.jobs.find(x => x.id === id);
    if (!j || j.status === "done" || j.status === "cancelled" || j.status === "rendering") return false;
    j.status = "cancelled"; j.updatedAt = this.now();
    await this.save();
    return true;
  }

  /**
   * Renders the oldest queued job. Saves "rendering" before calling the executor, so a crash leaves a
   * job that start() puts back. Done only when the host verifier confirmed the file on disk; the
   * credential is built from the verified values, never from the executor's claims. Without a
   * verifier nothing is rendered at all: the job waits as verifier_not_connected.
   */
  async runNext(): Promise<{ ran: false; reason: string } | { ran: true; job: RenderJob }> {
    this.need();
    if (!this.settings.enabled) return { ran: false, reason: "media_off" };
    const job = this.state.jobs.find(j => j.status === "queued");
    if (!job) return { ran: false, reason: "queue_empty" };
    const c = chooseExecutor(this.executors, this.settings);
    if (!c.ok) {
      job.waiting = c.reason; job.updatedAt = this.now();
      await this.save();
      return { ran: false, reason: c.reason };
    }
    if (!this.verifier) {
      job.waiting = "verifier_not_connected"; job.updatedAt = this.now();
      await this.save();
      return { ran: false, reason: "verifier_not_connected" };
    }
    const e = c.executor, verifier = this.verifier;
    job.status = "rendering"; job.attempts++; job.waiting = null; job.error = null; job.executor = { id: e.id, kind: e.kind }; job.updatedAt = this.now();
    await this.save();
    let problem: string | null = null, out: RenderOutput | null = null, artifact: VerifiedArtifact | null = null;
    try {
      out = await e.render({ id: job.id, plan: job.plan, captions: captionsVtt(job.plan) });
      if (!out || typeof out.path !== "string" || !out.path) problem = "executor returned no file";
      else if (!(out.durationMs > 0)) problem = "executor reported no duration";
    } catch (err) { problem = `render failed: ${err instanceof Error ? err.message : String(err)}`; }
    if (!problem) {
      try {
        const v = await verifier.verify({ path: out!.path, sha256: out!.sha256, sizeBytes: out!.sizeBytes });
        if (v.ok) artifact = v.artifact; else problem = `output not verified: ${v.reason}`;
      } catch (err) { problem = `output not verified: ${err instanceof Error ? err.message : String(err)}`; }
    }
    const now = this.now();
    if (problem || !artifact) {
      job.error = problem ?? "output not verified";
      job.status = job.attempts < this.settings.maxAttempts ? "queued" : "failed";
    } else {
      job.status = "done";
      job.output = { ...artifact, verifiedBy: verifier.id, claimedDurationMs: out!.durationMs };
      job.credential = credential(job, artifact, verifier.id, out!.durationMs, e, now);
    }
    job.updatedAt = now;
    await this.save();
    return { ran: true, job: structuredClone(job) };
  }

  view(): QueueRow[] { return queueView(this.state); }
  get(id: string): RenderJob | null { const j = this.state.jobs.find(x => x.id === id); return j ? structuredClone(j) : null; }
}

// ---------- module entry (sandbox: no executor, so rendering is not_connected) ----------

export function parseSettings(raw: unknown): { ok: true; settings: MediaSettings } | { ok: false; errors: string[] } {
  const r = raw === undefined ? {} : obj(raw);
  if (!r) return { ok: false, errors: ["settings"] };
  const s = { enabled: r.enabled ?? false, allowRemote: r.allowRemote ?? false, maxAttempts: r.maxAttempts ?? 3 } as MediaSettings;
  const errors = [
    ...(typeof s.enabled === "boolean" ? [] : ["enabled"]),
    ...(typeof s.allowRemote === "boolean" ? [] : ["allowRemote"]),
    ...(Number.isInteger(s.maxAttempts) && s.maxAttempts >= 1 && s.maxAttempts <= 5 ? [] : ["maxAttempts"]),
  ];
  return errors.length ? { ok: false, errors } : { ok: true, settings: s };
}

export const CONTRACT = {
  module: "caesar-media",
  defaultOff: true,
  actions: {
    contract: { payload: "{}", returns: "this object" },
    status: { payload: "{ settings? }", returns: "{ enabled, executor: not_connected, reason, allowRemote } (no executor in the sandbox)" },
    plan: { payload: "{ title?, script, character: { name, look } }", returns: "{ ok, plan } | { ok: false, error }" },
    preview: { payload: "same as plan", returns: "{ ok, preview: Preview }" },
    queue: { payload: "{ queue }", returns: "{ ok, rows: QueueRow[] }" },
    recover: { payload: "{ queue, now }", returns: "{ ok, queue, recovered }" },
  },
  host: "Renders only through an injected RenderExecutor (local first; remote only with allowRemote; unreviewed model licences refused) AND an injected ArtifactVerifier (createFileArtifactVerifier with the media root) that checks the real file. No verifier: nothing renders. Persists the queue; calls recover after a restart. Stores the credential record next to the file.",
} as const;

export function smoke(): boolean {
  const p = planStory({ script: "A fox at dawn.\nNarration: The fox wakes.\n\nThe fox runs.\nCaption: Go", character: { name: "Fox", look: "red fur, white tail" } });
  if (!p.ok || p.plan.shots.length !== 2 || p.plan.shots[0]!.characterRef !== p.plan.shots[1]!.characterRef) return false;
  return captionsVtt(p.plan).startsWith("WEBVTT") && chooseExecutor([], DEFAULT_SETTINGS).ok === false && recover({ v: 1, jobs: [] }, "2026-01-01T00:00:00Z").recovered.length === 0;
}

export function handle(action: string, payload: unknown): unknown {
  const p = obj(payload) ?? {};
  try {
    switch (action) {
      case "contract": return CONTRACT;
      case "status": {
        const s = parseSettings(p.settings);
        if (!s.ok) return s;
        const c = chooseExecutor([], s.settings);
        return { ok: true, status: { enabled: s.settings.enabled, executor: "not_connected", verifier: "not_connected", reason: c.ok ? null : c.reason, allowRemote: s.settings.allowRemote } };
      }
      case "plan": return planStory({ title: p.title, script: p.script, character: p.character });
      case "preview": { const r = planStory({ title: p.title, script: p.script, character: p.character }); return r.ok ? { ok: true, preview: preview(r.plan) } : r; }
      case "queue": return { ok: true, rows: queueView(parseQueue(p.queue)) };
      case "recover": {
        if (typeof p.now !== "string" || Number.isNaN(Date.parse(p.now))) return { ok: false, error: "invalid_time" };
        const r = recover(parseQueue(p.queue), new Date(p.now).toISOString());
        return { ok: true, queue: r.state, recovered: r.recovered };
      }
      default: return { ok: false, error: "unknown_action", action };
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "error" };
  }
}

export {
  createFfmpegRenderExecutor,
  detectFfmpeg,
  type FfmpegCommandRunner,
  type FfmpegDetection,
  type FfmpegRenderExecutorOptions,
  type FfmpegRunResult,
} from "./ffmpeg-executor.ts";
