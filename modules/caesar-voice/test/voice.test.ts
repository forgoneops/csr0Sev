import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
// Direct imports, not the core/modules barrel: keeps these suites independent of builtin registration.
import { ModuleHost } from "../../../core/modules/src/host.ts";
import { sha256Hex, validateManifest } from "../../../core/modules/src/manifest.ts";
import { SubprocessModuleSandboxRunner } from "../../../core/modules/src/sandbox.ts";
import {
  applyDictionary, DEFAULT_SETTINGS, formatTranscript, handle, parseSettings, smoke, status, VoiceService,
  type Drivers, type LibraryEntry, type Recognizer, type Segment, type VoiceSettings,
} from "../src/index.ts";

const dir = resolve(import.meta.dir, "..");
const ON: VoiceSettings = { ...DEFAULT_SETTINGS, enabled: true, consent: "granted" };
// Fixture "audio": bytes that spell what the fake recognizer will hear. No real audio anywhere.
const audio = (s: string) => new TextEncoder().encode(s);
const fakeRecognizer = (): Recognizer & { calls: number } => ({
  id: "fixture", calls: 0,
  async transcribe(a) {
    this.calls++;
    const words = new TextDecoder().decode(a.bytes).split(" ").filter(Boolean);
    return words.map((w, i): Segment => ({ startMs: i * 500, endMs: i * 500 + 400, text: w }));
  },
});
function memStore() { let e: LibraryEntry[] = []; return { saves: 0, async load() { return e; }, async save(n: LibraryEntry[]) { this.saves++; e = n; } }; }
function sink() { const got: string[] = []; return { got, d: { id: "test-window", async insert(t: string) { got.push(t); return { ok: true, method: "portal" as const }; } } }; }
let clockMs = Date.parse("2026-12-07T10:00:00Z");
const clock = () => new Date(clockMs);
let n = 0;
const drivers = (extra: Partial<Drivers> = {}): Drivers => ({ recognizer: fakeRecognizer(), clock, newId: () => `e${++n}`, ...extra });

describe("manifest and defaults", () => {
  test("manifest valid, checksum matches (re-run sha256sum src/index.ts after editing)", async () => {
    const m = validateManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
    expect(m).toMatchObject({ id: "caesar-voice", entry: "src/index.ts", grants: ["ui:panel"] });
    expect(m.sha256).toBe(sha256Hex(await readFile(join(dir, "src/index.ts"))));
  });

  test("off by default: no wake, no kept audio, consent unknown; missing drivers are visibly not_connected", () => {
    const p = parseSettings(undefined);
    expect(p.ok && p.settings).toEqual(DEFAULT_SETTINGS);
    expect(status(DEFAULT_SETTINGS, {})).toEqual({
      enabled: false, consent: "unknown", recognizer: "not_connected", wakeDetector: "not_connected", sink: "not_connected",
      recording: { state: "idle", startedAt: null, trigger: null }, indicator: false, wake: "off", audioPolicy: "discard",
      canDictate: { ok: false, reason: "voice_off" },
    });
    expect(status({ ...ON, wake: { enabled: true, phrase: "hey caesar" } }, {}).wake).toBe("not_connected");
    expect(status({ ...DEFAULT_SETTINGS, enabled: true }, {}).canDictate.reason).toBe("consent_required");
    expect(status(ON, {}).canDictate.reason).toBe("recognizer_not_connected");
  });

  test("settings are validated with the field named", () => {
    expect(parseSettings({ dictation: { mode: "shout", shortcut: "Ctrl+Alt+Shift+Super+X" }, consent: "yes", dictionary: [{ from: "", to: "x" }] }))
      .toEqual({ ok: false, errors: ["consent", "dictation.mode", "dictation.shortcut", "dictionary"] });
    expect(parseSettings({ wake: { enabled: true, phrase: "x" } })).toEqual({ ok: false, errors: ["wake.phrase"] });
  });
});

describe("B-005 dictation", () => {
  test("tap mode: scripted key events start and stop; text arrives in the test window", async () => {
    const s = sink();
    const v = new VoiceService(ON, drivers({ sink: s.d }));
    expect(await v.key({ type: "down" })).toEqual({ action: "started" });
    expect(v.status()).toMatchObject({ indicator: true, recording: { state: "recording", trigger: "key" } });
    expect(await v.key({ type: "up" })).toEqual({ action: "ignored" });
    expect(await v.key({ type: "down", repeat: true })).toEqual({ action: "ignored" });
    v.push(audio("hello from the fixture"));
    const r = await v.key({ type: "down" });
    expect(r.action).toBe("stopped");
    expect(r.result).toMatchObject({ ok: true, text: "hello from the fixture", inserted: true, method: "portal" });
    expect(s.got).toEqual(["hello from the fixture"]);
    expect(v.status()).toMatchObject({ indicator: false, recording: { state: "idle" } });
  });

  test("hold mode: down starts, up stops; buttons do the same", async () => {
    const s = sink();
    const v = new VoiceService({ ...ON, dictation: { mode: "hold", shortcut: "Super+H" } }, drivers({ sink: s.d }));
    await v.key({ type: "down" });
    v.push(audio("held"));
    expect((await v.key({ type: "up" })).result).toMatchObject({ ok: true, text: "held" });
    expect(v.start("click")).toEqual({ ok: true });
    expect(v.status().recording.trigger).toBe("click");
    v.push(audio("clicked"));
    expect(await v.stop()).toMatchObject({ ok: true, text: "clicked" });
    expect(s.got).toEqual(["held", "clicked"]);
  });

  test("no time limit: a two-hour session is still one dictation", async () => {
    const v = new VoiceService(ON, drivers({ sink: sink().d }));
    v.start();
    for (let i = 0; i < 120; i++) { clockMs += 60_000; v.push(audio(`w${i} `)); }
    const r = await v.stop();
    expect(r.ok && r.text.split(" ").length).toBe(120);
    expect((await v.library())[0]!.durationMs).toBe(120 * 60_000);
  });

  test("refused when off, without consent or recognizer; never fake text", async () => {
    expect(new VoiceService(DEFAULT_SETTINGS, drivers()).start()).toEqual({ ok: false, reason: "voice_off" });
    expect(new VoiceService({ ...ON, consent: "denied" }, drivers()).start()).toEqual({ ok: false, reason: "consent_required" });
    const none = new VoiceService(ON, { clock });
    expect(none.start()).toEqual({ ok: false, reason: "recognizer_not_connected" });
    expect(none.push(audio("x"))).toBe(false);
    expect(await none.stop()).toEqual({ ok: false, reason: "not_recording" });
    // Withdrawing consent mid-recording drops the buffer.
    const v = new VoiceService(ON, drivers());
    v.start(); v.push(audio("secret"));
    v.updateSettings({ ...ON, consent: "denied" });
    expect(v.status().recording.state).toBe("idle");
    expect(await v.library()).toEqual([]);
  });

  test("personal dictionary: whole words, case-insensitive, longest first", () => {
    const dict = [{ from: "cesar", to: "Caesar" }, { from: "cesar os", to: "CaesarOS" }, { from: "a.i.", to: "AI" }];
    expect(applyDictionary("Cesar os uses cesar and a.i. but not cesarean", dict)).toBe("CaesarOS uses Caesar and AI but not cesarean");
    expect(applyDictionary("żółw cesar", [{ from: "żółw", to: "Żółw" }])).toBe("Żółw cesar");
  });

  test("raw audio is not kept by default; kept only when the owner turns it on", async () => {
    const store = memStore();
    const v = new VoiceService(ON, drivers({ store, sink: sink().d }));
    v.start(); v.push(audio("first")); await v.stop();
    const [e] = await store.load();
    expect(e!.audio).toBeNull();
    expect(await v.play(e!.id)).toEqual({ ok: false, reason: "audio_not_kept" });
    const keep = new VoiceService({ ...ON, keepAudio: true }, drivers({ store, sink: sink().d }));
    keep.start(); keep.push(audio("kept")); await keep.stop();
    expect((await keep.library())[0]).toMatchObject({ hasAudio: true, preview: "kept" });
    expect(await keep.play((await keep.library())[0]!.id)).toMatchObject({ ok: true, kind: "kept_audio", base64: Buffer.from("kept").toString("base64") });
  });

  test("a sink that fails still saves the text, and says so", async () => {
    const v = new VoiceService(ON, drivers({ sink: { id: "broken", async insert() { return { ok: false, method: "paste" as const, error: "no_focus" }; } } }));
    v.start(); v.push(audio("keep me"));
    expect(await v.stop()).toMatchObject({ ok: true, inserted: false, insertError: "no_focus" });
    const noSink = new VoiceService(ON, drivers());
    noSink.start(); noSink.push(audio("x"));
    expect(await noSink.stop()).toMatchObject({ ok: true, inserted: false, insertError: "sink_not_connected" });
  });

  test("a recognizer that throws or returns junk is a failure, not text", async () => {
    for (const bad of [async () => { throw new Error("model missing"); }, async () => [{ startMs: 5, endMs: 1, text: "x" }], async () => "nope"]) {
      const v = new VoiceService(ON, { recognizer: { id: "bad", transcribe: bad as never }, clock });
      v.start(); v.push(audio("x"));
      const r = await v.stop();
      expect(r.ok).toBe(false);
      expect(v.status().recording.state).toBe("idle");
    }
  });
});

describe("B-006 wake word", () => {
  const detector = { id: "local", calls: 0, async detect(s: Uint8Array, phrase: string) { this.calls++; return new TextDecoder().decode(s).toLowerCase().includes(phrase); } };
  const wakeOn: VoiceSettings = { ...ON, wake: { enabled: true, phrase: "hey caesar" } };

  test("a sample with the word triggers, one without does not, and nothing is written", async () => {
    const store = memStore();
    const tmp = await mkdtemp(join(tmpdir(), "wake-"));
    try {
      const v = new VoiceService(wakeOn, drivers({ wake: detector, store }));
      expect(v.status()).toMatchObject({ wake: "listening", indicator: true });
      expect(await v.wakeSample(audio("ok Hey Caesar open notes"))).toEqual({ triggered: true });
      expect(await v.wakeSample(audio("hey there"))).toEqual({ triggered: false });
      expect(store.saves).toBe(0);
      expect(await readdir(tmp)).toEqual([]);
    } finally { await rm(tmp, { recursive: true, force: true }); }
  });

  test("off by default and off without consent: the detector is never even called", async () => {
    detector.calls = 0;
    for (const s of [ON, { ...wakeOn, consent: "denied" as const }, { ...wakeOn, enabled: false }]) {
      const v = new VoiceService(s, drivers({ wake: detector }));
      expect(await v.wakeSample(audio("hey caesar"))).toEqual({ triggered: false, reason: "wake_off" });
      expect(v.status().indicator).toBe(false);
    }
    expect(detector.calls).toBe(0);
    expect(await new VoiceService(wakeOn, drivers()).wakeSample(audio("hey caesar"))).toEqual({ triggered: false, reason: "wake_not_connected" });
  });
});

describe("B-026 transcription and library", () => {
  test("a stored file yields text with timestamps; the library lists, plays and deletes", async () => {
    const store = memStore();
    const v = new VoiceService(ON, drivers({ store }));
    const r = await v.transcribeFile({ name: "meeting.mp4", ref: "/home/me/Videos/meeting.mp4", audio: { format: "mp4", bytes: audio("one two three") } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(formatTranscript(r.entry.segments)).toBe("[00:00.000] one\n[00:00.500] two\n[00:01.000] three");
    expect(await v.library()).toEqual([{ id: r.entry.id, source: "file", name: "meeting.mp4", createdAt: r.entry.createdAt, durationMs: 1400, preview: "one two three", hasAudio: false, sourceRef: "/home/me/Videos/meeting.mp4" }]);
    expect(await v.play(r.entry.id)).toEqual({ ok: true, kind: "source_file", ref: "/home/me/Videos/meeting.mp4" });
    expect(await v.remove(r.entry.id)).toBe(true);
    expect(await v.library()).toEqual([]);
    expect(await v.remove(r.entry.id)).toBe(false);
    expect(await v.play("nope")).toEqual({ ok: false, reason: "not_found" });
  });

  test("refusals: off, no recognizer, bad format, empty file", async () => {
    const f = { name: "a", ref: "a", audio: { format: "wav" as const, bytes: audio("x") } };
    expect(await new VoiceService(DEFAULT_SETTINGS, drivers()).transcribeFile(f)).toEqual({ ok: false, reason: "voice_off" });
    expect(await new VoiceService(ON, {}).transcribeFile(f)).toEqual({ ok: false, reason: "recognizer_not_connected" });
    expect(await new VoiceService(ON, drivers()).transcribeFile({ ...f, audio: { format: "exe" as never, bytes: audio("x") } })).toEqual({ ok: false, reason: "unsupported_format" });
    expect(await new VoiceService(ON, drivers()).transcribeFile({ ...f, audio: { format: "wav", bytes: new Uint8Array() } })).toEqual({ ok: false, reason: "empty_file" });
  });
});

describe("module entry and sandbox", () => {
  test("handle never throws and reports drivers as not_connected", () => {
    expect(handle("status", {})).toMatchObject({ ok: true, status: { recognizer: "not_connected", enabled: false } });
    expect(handle("settings", { settings: { consent: "maybe" } })).toEqual({ ok: false, errors: ["consent"] });
    expect(handle("transcript", { segments: [{ startMs: 1, endMs: 0, text: "x" }] })).toMatchObject({ ok: false });
    expect(handle("library", { entries: [null, { id: 5 }] })).toEqual({ ok: true, rows: [] });
    expect(handle("nope", {})).toEqual({ ok: false, error: "unknown_action", action: "nope" });
    expect(smoke()).toBe(true);
  });

  let tmp = "";
  beforeAll(async () => { tmp = await mkdtemp(join(tmpdir(), "caesar-voice-")); });
  afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });
  test("installs in the real sandbox and answers status", async () => {
    const host = new ModuleHost({ stateFile: join(tmp, "m.json"), runner: new SubprocessModuleSandboxRunner({ timeoutMs: 10_000 }) });
    expect((await host.install(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")), dir)).ok).toBe(true);
    const r = await host.invoke("caesar-voice", "status", { settings: { enabled: true, consent: "granted" } }, "ui:panel");
    expect(r).toMatchObject({ ok: true, result: { ok: true, status: { recognizer: "not_connected", canDictate: { ok: false, reason: "recognizer_not_connected" } } } });
  }, 60_000);
});
