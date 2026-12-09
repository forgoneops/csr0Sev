// caesar-voice: dictation anywhere (B-005), a local wake word (B-006), and file transcription with a
// recordings library (B-026). Written from the capability rows only.
//
// Off by default. This module never opens a microphone, downloads a model or calls the network. All
// audio comes in through injected drivers (a recognizer, a local wake detector, a text sink); a missing
// driver is reported as not_connected and nothing is pretended. Raw audio is not kept unless the owner
// turns keepAudio on. Self-contained: only this file is checksummed, so it imports nothing.

export type Lang = "en" | "pl";
export type Connection = "connected" | "not_connected";
export type Consent = "unknown" | "granted" | "denied";

export interface VoiceSettings {
  enabled: boolean;
  consent: Consent;
  dictation: { mode: "tap" | "hold"; shortcut: string };
  wake: { enabled: boolean; phrase: string };
  keepAudio: boolean;
  dictionary: { from: string; to: string }[];
}
export const DEFAULT_SETTINGS: VoiceSettings = {
  enabled: false, consent: "unknown",
  dictation: { mode: "tap", shortcut: "Super+H" },
  wake: { enabled: false, phrase: "hey caesar" },
  keepAudio: false, dictionary: [],
};

// ---------- drivers (injected by the host or a test) ----------

export interface AudioInput { format: "wav" | "mp3" | "m4a" | "ogg" | "flac" | "webm" | "mp4"; bytes: Uint8Array; durationMs?: number }
export interface Segment { startMs: number; endMs: number; text: string }
/** Speech to text. Must run locally or be the host's choice; this module adds no network. */
export interface Recognizer { id: string; transcribe(audio: AudioInput, opts: { lang: Lang }): Promise<Segment[]> }
/** Local wake-word check on a short sample. Never stores the sample. */
export interface WakeDetector { id: string; detect(sample: Uint8Array, phrase: string): Promise<boolean> }
/** Puts text where the cursor is: paste, a desktop portal, or the clipboard as a fallback. */
export interface TextSink { id: string; insert(text: string): Promise<{ ok: boolean; method: "paste" | "portal" | "clipboard"; error?: string }> }
/** Where the library lives. The host persists it; tests use memory. */
export interface LibraryStore { load(): Promise<LibraryEntry[]>; save(entries: LibraryEntry[]): Promise<void> }
export interface Drivers { recognizer?: Recognizer; wake?: WakeDetector; sink?: TextSink; store?: LibraryStore; clock?: () => Date; newId?: () => string }

export interface LibraryEntry {
  id: string; source: "dictation" | "file"; createdAt: string; durationMs: number | null; lang: Lang;
  name: string; text: string; segments: Segment[];
  /** Raw audio only when keepAudio was on; otherwise null and the audio is gone. */
  audio: { format: AudioInput["format"]; base64: string } | null;
  /** For files: where the original lives. The library never copies it. */
  sourceRef: string | null;
}

// ---------- settings ----------

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
const SHORTCUT = /^(?:(?:Ctrl|Alt|Shift|Super)\+){0,3}[A-Za-z0-9]{1,10}$/;

/** Fills defaults; refuses bad values with the field named. Consent is only ever set by the owner's own click. */
export function parseSettings(raw: unknown): { ok: true; settings: VoiceSettings } | { ok: false; errors: string[] } {
  const r = raw === undefined ? {} : obj(raw);
  if (!r) return { ok: false, errors: ["settings"] };
  const d = obj(r.dictation) ?? {}, w = obj(r.wake) ?? {};
  const s: VoiceSettings = {
    enabled: r.enabled ?? DEFAULT_SETTINGS.enabled,
    consent: r.consent ?? DEFAULT_SETTINGS.consent,
    dictation: { mode: d.mode ?? DEFAULT_SETTINGS.dictation.mode, shortcut: d.shortcut ?? DEFAULT_SETTINGS.dictation.shortcut },
    wake: { enabled: w.enabled ?? DEFAULT_SETTINGS.wake.enabled, phrase: w.phrase ?? DEFAULT_SETTINGS.wake.phrase },
    keepAudio: r.keepAudio ?? DEFAULT_SETTINGS.keepAudio,
    dictionary: r.dictionary ?? [],
  } as VoiceSettings;
  const errors: string[] = [];
  if (typeof s.enabled !== "boolean") errors.push("enabled");
  if (!["unknown", "granted", "denied"].includes(s.consent)) errors.push("consent");
  if (s.dictation.mode !== "tap" && s.dictation.mode !== "hold") errors.push("dictation.mode");
  if (typeof s.dictation.shortcut !== "string" || !SHORTCUT.test(s.dictation.shortcut)) errors.push("dictation.shortcut");
  if (typeof s.wake.enabled !== "boolean") errors.push("wake.enabled");
  if (typeof s.wake.phrase !== "string" || s.wake.phrase.trim().length < 2 || s.wake.phrase.length > 40) errors.push("wake.phrase");
  if (typeof s.keepAudio !== "boolean") errors.push("keepAudio");
  if (!Array.isArray(s.dictionary) || s.dictionary.length > 500 ||
      !s.dictionary.every(e => typeof e?.from === "string" && typeof e?.to === "string" && e.from.trim() && e.from.length <= 60 && e.to.length <= 120)) errors.push("dictionary");
  return errors.length ? { ok: false, errors } : { ok: true, settings: { ...s, dictionary: s.dictionary.map(e => ({ from: e.from.trim(), to: e.to })) } };
}

/** Personal dictionary: whole-word, case-insensitive; longer entries win over their prefixes. */
export function applyDictionary(text: string, dictionary: VoiceSettings["dictionary"]): string {
  const sorted = [...dictionary].sort((a, b) => b.from.length - a.from.length);
  let out = text;
  for (const { from, to } of sorted) {
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "giu"), () => to);
  }
  return out;
}

// ---------- status: what the UI must show ----------

export interface RecordingState { state: "idle" | "recording" | "processing"; startedAt: string | null; trigger: "key" | "click" | null }
export interface VoiceStatus {
  enabled: boolean; consent: Consent;
  recognizer: Connection; wakeDetector: Connection; sink: Connection;
  recording: RecordingState;
  /** True whenever the microphone may be in use: recording, processing, or wake listening. */
  indicator: boolean;
  wake: "off" | "listening" | "not_connected";
  audioPolicy: "discard" | "keep";
  canDictate: { ok: boolean; reason: string | null };
}

function why(s: VoiceSettings, d: Pick<Drivers, "recognizer">): string | null {
  if (!s.enabled) return "voice_off";
  if (s.consent !== "granted") return "consent_required";
  if (!d.recognizer) return "recognizer_not_connected";
  return null;
}

export function status(s: VoiceSettings, d: Pick<Drivers, "recognizer" | "wake" | "sink">, rec: RecordingState = { state: "idle", startedAt: null, trigger: null }): VoiceStatus {
  const wakeOn = s.enabled && s.consent === "granted" && s.wake.enabled;
  const wake = !wakeOn ? "off" : d.wake ? "listening" : "not_connected";
  const reason = why(s, d);
  return {
    enabled: s.enabled, consent: s.consent,
    recognizer: d.recognizer ? "connected" : "not_connected", wakeDetector: d.wake ? "connected" : "not_connected", sink: d.sink ? "connected" : "not_connected",
    recording: rec, indicator: rec.state !== "idle" || wake === "listening", wake,
    audioPolicy: s.keepAudio ? "keep" : "discard", canDictate: { ok: reason === null, reason },
  };
}

// ---------- in-process service with injected drivers ----------

const FORMATS: AudioInput["format"][] = ["wav", "mp3", "m4a", "ogg", "flac", "webm", "mp4"];
const MAX_FILE_BYTES = 2 * 1024 ** 3;

function cleanSegments(raw: unknown): Segment[] {
  if (!Array.isArray(raw)) throw new Error("recognizer returned no segments");
  return raw.map(r => {
    const s = obj(r);
    if (!s || typeof s.text !== "string" || !Number.isFinite(s.startMs) || !Number.isFinite(s.endMs) || (s.endMs as number) < (s.startMs as number) || (s.startMs as number) < 0) {
      throw new Error("recognizer returned a malformed segment");
    }
    return { startMs: Math.round(s.startMs as number), endMs: Math.round(s.endMs as number), text: s.text };
  }).sort((a, b) => a.startMs - b.startMs);
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

export type DictationResult =
  | { ok: true; text: string; inserted: boolean; method: "paste" | "portal" | "clipboard" | null; entryId: string; insertError?: string }
  | { ok: false; reason: string };

/**
 * One dictation session. Start and stop come from key events (tap toggles, hold = down/up) or from
 * clicks; both paths are the same. There is no time limit. The audio buffer is fed by the host's
 * capture driver through push(); this class never opens a device itself.
 */
export class VoiceService {
  private rec: RecordingState = { state: "idle", startedAt: null, trigger: null };
  private chunks: Uint8Array[] = [];
  private chunkFormat: AudioInput["format"] = "wav";
  private readonly clock: () => Date;
  private readonly newId: () => string;
  private memory: LibraryEntry[] = [];

  constructor(private settings: VoiceSettings, private readonly d: Drivers = {}) {
    this.clock = d.clock ?? (() => new Date());
    this.newId = d.newId ?? (() => crypto.randomUUID());
  }

  status(): VoiceStatus { return status(this.settings, this.d, { ...this.rec }); }
  updateSettings(s: VoiceSettings) { this.settings = s; if (!s.enabled || s.consent !== "granted") this.cancel(); }

  private async load() { return this.d.store ? this.d.store.load() : this.memory; }
  private async save(e: LibraryEntry[]) { if (this.d.store) await this.d.store.save(e); else this.memory = e; }

  /** Key events: tap mode toggles on key down; hold mode starts on down and stops on up. Auto-repeat is ignored. */
  async key(ev: { type: "down" | "up"; repeat?: boolean }): Promise<{ action: "started" | "stopped" | "ignored"; result?: DictationResult; reason?: string }> {
    if (ev.repeat) return { action: "ignored" };
    const mode = this.settings.dictation.mode;
    if (ev.type === "down") {
      if (this.rec.state === "recording" && mode === "tap") return { action: "stopped", result: await this.stop() };
      if (this.rec.state !== "idle") return { action: "ignored" };
      const r = this.start("key");
      return r.ok ? { action: "started" } : { action: "ignored", reason: r.reason };
    }
    if (mode === "hold" && this.rec.state === "recording") return { action: "stopped", result: await this.stop() };
    return { action: "ignored" };
  }

  /** Same as the key, for a button: every action is clickable. */
  start(trigger: "key" | "click" = "click"): { ok: true } | { ok: false; reason: string } {
    const reason = why(this.settings, this.d);
    if (reason) return { ok: false, reason };
    if (this.rec.state !== "idle") return { ok: false, reason: "already_recording" };
    this.chunks = [];
    this.rec = { state: "recording", startedAt: this.clock().toISOString(), trigger };
    return { ok: true };
  }

  /** Audio from the host's capture driver. Refused unless a recording is running. */
  push(chunk: Uint8Array, format: AudioInput["format"] = "wav"): boolean {
    if (this.rec.state !== "recording") return false;
    this.chunkFormat = format;
    this.chunks.push(chunk);
    return true;
  }

  cancel() { this.chunks = []; this.rec = { state: "idle", startedAt: null, trigger: null }; }

  async stop(): Promise<DictationResult> {
    if (this.rec.state !== "recording") return { ok: false, reason: "not_recording" };
    const startedAt = this.rec.startedAt!;
    this.rec = { ...this.rec, state: "processing" };
    const size = this.chunks.reduce((n, c) => n + c.length, 0);
    const bytes = new Uint8Array(size);
    let o = 0;
    for (const c of this.chunks) { bytes.set(c, o); o += c.length; }
    this.chunks = []; // raw audio leaves memory here unless it is kept below
    try {
      if (!this.d.recognizer) return { ok: false, reason: "recognizer_not_connected" };
      const lang: Lang = "en";
      const durationMs = Math.max(0, this.clock().getTime() - Date.parse(startedAt));
      const segments = cleanSegments(await this.d.recognizer.transcribe({ format: this.chunkFormat, bytes, durationMs }, { lang }));
      const text = applyDictionary(segments.map(s => s.text.trim()).filter(Boolean).join(" "), this.settings.dictionary);
      const entry: LibraryEntry = {
        id: this.newId(), source: "dictation", createdAt: startedAt, durationMs, lang, name: text.slice(0, 60) || "(empty)", text,
        segments: segments.map(s => ({ ...s, text: applyDictionary(s.text, this.settings.dictionary) })),
        audio: this.settings.keepAudio ? { format: this.chunkFormat, base64: b64(bytes) } : null, sourceRef: null,
      };
      await this.save([entry, ...(await this.load())]);
      if (!text) return { ok: true, text, inserted: false, method: null, entryId: entry.id };
      if (!this.d.sink) return { ok: true, text, inserted: false, method: null, entryId: entry.id, insertError: "sink_not_connected" };
      const ins = await this.d.sink.insert(text);
      return { ok: true, text, inserted: ins.ok, method: ins.ok ? ins.method : null, entryId: entry.id, ...(ins.ok ? {} : { insertError: ins.error ?? "insert_failed" }) };
    } catch (err) {
      return { ok: false, reason: `recognizer_failed: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      this.rec = { state: "idle", startedAt: null, trigger: null };
    }
  }

  /**
   * B-006: checks one short sample locally. The sample is never stored, logged or returned; only the
   * yes/no comes back. Off unless voice, consent and wake are all on.
   */
  async wakeSample(sample: Uint8Array): Promise<{ triggered: boolean; reason?: string }> {
    const st = this.status();
    if (st.wake === "off") return { triggered: false, reason: "wake_off" };
    if (!this.d.wake) return { triggered: false, reason: "wake_not_connected" };
    return { triggered: (await this.d.wake.detect(sample, this.settings.wake.phrase)) === true };
  }

  /** B-026: transcribe a stored audio or video file. The original stays where it is. */
  async transcribeFile(input: { name: string; ref: string; audio: AudioInput; lang?: Lang }): Promise<{ ok: true; entry: LibraryEntry } | { ok: false; reason: string }> {
    if (!this.settings.enabled) return { ok: false, reason: "voice_off" };
    if (!this.d.recognizer) return { ok: false, reason: "recognizer_not_connected" };
    if (!FORMATS.includes(input.audio.format)) return { ok: false, reason: "unsupported_format" };
    if (input.audio.bytes.length === 0) return { ok: false, reason: "empty_file" };
    if (input.audio.bytes.length > MAX_FILE_BYTES) return { ok: false, reason: "file_too_large" };
    const lang = input.lang ?? "en";
    let segments: Segment[];
    try { segments = cleanSegments(await this.d.recognizer.transcribe(input.audio, { lang })); }
    catch (err) { return { ok: false, reason: `recognizer_failed: ${err instanceof Error ? err.message : String(err)}` }; }
    const entry: LibraryEntry = {
      id: this.newId(), source: "file", createdAt: this.clock().toISOString(), durationMs: input.audio.durationMs ?? (segments.at(-1)?.endMs ?? null),
      lang, name: input.name.slice(0, 120), text: applyDictionary(segments.map(s => s.text.trim()).join(" "), this.settings.dictionary),
      segments, audio: null, sourceRef: input.ref.slice(0, 1000),
    };
    await this.save([entry, ...(await this.load())]);
    return { ok: true, entry };
  }

  async library(): Promise<LibraryRow[]> { return (await this.load()).map(libraryRow); }
  /** What a player needs: kept audio, the original file, or a plain "no audio". */
  async play(id: string): Promise<{ ok: true; kind: "kept_audio"; format: string; base64: string } | { ok: true; kind: "source_file"; ref: string } | { ok: false; reason: "not_found" | "audio_not_kept" }> {
    const e = (await this.load()).find(x => x.id === id);
    if (!e) return { ok: false, reason: "not_found" };
    if (e.audio) return { ok: true, kind: "kept_audio", format: e.audio.format, base64: e.audio.base64 };
    if (e.sourceRef) return { ok: true, kind: "source_file", ref: e.sourceRef };
    return { ok: false, reason: "audio_not_kept" };
  }
  /** Deletes the transcript and any kept audio. The original of a transcribed file is the owner's and is left alone. */
  async remove(id: string): Promise<boolean> {
    const all = await this.load();
    const next = all.filter(x => x.id !== id);
    if (next.length === all.length) return false;
    await this.save(next);
    return true;
  }
}

export interface LibraryRow { id: string; source: LibraryEntry["source"]; name: string; createdAt: string; durationMs: number | null; preview: string; hasAudio: boolean; sourceRef: string | null }
export const libraryRow = (e: LibraryEntry): LibraryRow =>
  ({ id: e.id, source: e.source, name: e.name, createdAt: e.createdAt, durationMs: e.durationMs, preview: e.text.slice(0, 140), hasAudio: e.audio !== null, sourceRef: e.sourceRef });

/** Timestamped transcript, e.g. "[00:01.250] hello". */
export function formatTranscript(segments: Segment[]): string {
  const ts = (ms: number) => `${String(Math.floor(ms / 60_000)).padStart(2, "0")}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
  return segments.map(s => `[${ts(s.startMs)}] ${s.text.trim()}`).join("\n");
}

// ---------- module entry (sandbox: no drivers, so every provider is not_connected) ----------

export const CONTRACT = {
  module: "caesar-voice",
  defaultOff: true,
  actions: {
    contract: { payload: "{}", returns: "this object" },
    status: { payload: "{ settings? }", returns: "VoiceStatus (in the sandbox every driver is not_connected)" },
    settings: { payload: "{ settings }", returns: "{ ok, settings } | { ok: false, errors }" },
    dictionary: { payload: "{ text, settings }", returns: "{ ok, text }" },
    library: { payload: "{ entries }", returns: "LibraryRow[]" },
    transcript: { payload: "{ segments }", returns: "{ ok, text }" },
  },
  status: "VoiceStatus { enabled, consent: unknown|granted|denied, recognizer/wakeDetector/sink: connected|not_connected, recording: { state: idle|recording|processing, startedAt, trigger }, indicator, wake: off|listening|not_connected, audioPolicy: discard|keep, canDictate: { ok, reason } }",
  privacy: "No microphone access, no model download, no network. Raw audio discarded unless keepAudio. Wake samples never stored. The indicator is true whenever audio may be in use.",
} as const;

export function smoke(): boolean {
  const p = parseSettings(undefined);
  if (!p.ok || p.settings.enabled || p.settings.keepAudio || p.settings.wake.enabled) return false;
  const st = status(p.settings, {});
  return st.recognizer === "not_connected" && !st.indicator && st.canDictate.reason === "voice_off" && applyDictionary("cesar", [{ from: "cesar", to: "Caesar" }]) === "Caesar";
}

export function handle(action: string, payload: unknown): unknown {
  const p = obj(payload) ?? {};
  try {
    switch (action) {
      case "contract": return CONTRACT;
      case "status": case "settings": {
        const s = parseSettings(p.settings);
        if (!s.ok) return s;
        return action === "status" ? { ok: true, status: status(s.settings, {}) } : s;
      }
      case "dictionary": {
        const s = parseSettings(p.settings);
        if (!s.ok) return s;
        return { ok: true, text: applyDictionary(typeof p.text === "string" ? p.text.slice(0, 100_000) : "", s.settings.dictionary) };
      }
      case "library": return { ok: true, rows: (Array.isArray(p.entries) ? p.entries : []).filter(e => obj(e) && typeof (e as LibraryEntry).id === "string").map(e => libraryRow(e as LibraryEntry)) };
      case "transcript": return { ok: true, text: formatTranscript(cleanSegments(p.segments)) };
      default: return { ok: false, error: "unknown_action", action };
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "error" };
  }
}
