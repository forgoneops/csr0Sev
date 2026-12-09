import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

// ── Shared helpers ───────────────────────────────────────────────────────────

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${randomUUID()}`;
  const fh = await open(tmp, "wx", 0o600);
  try {
    await fh.writeFile(JSON.stringify(data, null, 2));
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await rename(tmp, filePath);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:bearer|token|api[_-]?key|password|secret)\s*[:=]\s*["']?[A-Za-z0-9._+/=-]{12,}/i,
];

const DEFAULT_PASSWORD_MANAGERS = new Set([
  "1password",
  "bitwarden",
  "keepassxc",
  "keepass",
  "enpass",
  "dashlane",
  "lastpass",
  "protonpass",
  "gnome-keyring",
  "kwallet",
]);

export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(text));
}

// ── B-001, B-002, B-003, B-020, B-021, B-027: Activity Memory & Reflect ──────

export interface DesktopCaptureEvent {
  timestamp?: string;
  appName: string;
  windowTitle: string;
  summary: string;
  entities?: string[];
  idle?: boolean;
  locked?: boolean;
  privateWindow?: boolean;
}

export interface DesktopCaptureDriver {
  poll(): Promise<DesktopCaptureEvent | null> | DesktopCaptureEvent | null;
}

export interface ActivityObservation {
  id: string;
  timestamp: string;
  appName: string;
  windowTitle: string;
  summary: string;
  entityIds: string[];
}

export interface MemoryEntity {
  id: string;
  name: string;
  aliases: string[];
  kind: "person" | "project" | "topic";
  mergedInto?: string | null;
  observationIds: string[];
}

export interface EntityMergeProposal {
  id: string;
  sourceEntityId: string;
  targetEntityId: string;
  reason: string;
  observationIds: string[];
  status: "pending" | "accepted" | "dismissed";
  createdAt: string;
}

export interface EntityMergeRecord {
  id: string;
  proposalId: string;
  sourceEntityId: string;
  targetEntityId: string;
  previousSourceSnapshot: MemoryEntity;
  previousTargetSnapshot: MemoryEntity;
  mergedAt: string;
  undoneAt?: string | null;
}

export interface ReflectProposal {
  id: string;
  title: string;
  reason: string;
  observationIds: string[];
  status: "pending" | "accepted" | "dismissed";
  createdAt: string;
}

export interface ActivityMemoryState {
  version: 1;
  /** B-001: opt-in by default; paused until owner explicitly enables. */
  paused: boolean;
  blockedApps: string[];
  retentionDays: number;
  preferences: Record<string, string>;
  observations: ActivityObservation[];
  entities: MemoryEntity[];
  mergeProposals: EntityMergeProposal[];
  mergeHistory: EntityMergeRecord[];
  reflectProposals: ReflectProposal[];
}

export interface ActivityMemoryOptions {
  filePath?: string;
  clock?: () => Date;
  captureDriver?: DesktopCaptureDriver;
}

const defaultMemoryState = (): ActivityMemoryState => ({
  version: 1,
  paused: true,
  blockedApps: ["1password", "bitwarden", "keepassxc"],
  retentionDays: 7,
  preferences: {},
  observations: [],
  entities: [],
  mergeProposals: [],
  mergeHistory: [],
  reflectProposals: [],
});

export class ActivityMemoryStore {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private readonly captureDriver?: DesktopCaptureDriver;
  private state: ActivityMemoryState = defaultMemoryState();
  private loaded = false;

  constructor(options: ActivityMemoryOptions = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
    this.captureDriver = options.captureDriver;
  }

  hasCaptureDriver(): boolean {
    return this.captureDriver !== undefined;
  }

  async load(): Promise<ActivityMemoryState> {
    if (this.loaded) return structuredClone(this.state);
    if (this.filePath) {
      try {
        const raw = JSON.parse(await readFile(this.filePath, "utf8")) as Partial<ActivityMemoryState>;
        this.state = {
          ...defaultMemoryState(),
          ...raw,
          version: 1,
          blockedApps: Array.isArray(raw.blockedApps) ? raw.blockedApps : defaultMemoryState().blockedApps,
          observations: Array.isArray(raw.observations) ? raw.observations : [],
          entities: Array.isArray(raw.entities) ? raw.entities : [],
          mergeProposals: Array.isArray(raw.mergeProposals) ? raw.mergeProposals : [],
          mergeHistory: Array.isArray(raw.mergeHistory) ? raw.mergeHistory : [],
          reflectProposals: Array.isArray(raw.reflectProposals) ? raw.reflectProposals : [],
        };
      } catch {
        this.state = defaultMemoryState();
      }
    }
    this.loaded = true;
    return structuredClone(this.state);
  }

  private async save(): Promise<void> {
    if (!this.filePath) return;
    await atomicWriteJson(this.filePath, this.state);
  }

  async getState(): Promise<ActivityMemoryState & { driverStatus: "connected" | "not_connected" }> {
    const s = await this.load();
    return { ...s, driverStatus: this.captureDriver ? "connected" : "not_connected" };
  }

  async setPaused(paused: boolean): Promise<ActivityMemoryState> {
    await this.load();
    this.state.paused = Boolean(paused);
    await this.save();
    return structuredClone(this.state);
  }

  async setBlockedApps(apps: string[]): Promise<ActivityMemoryState> {
    await this.load();
    const cleaned = [...new Set(apps.map((a) => a.trim().toLowerCase()).filter(Boolean))];
    this.state.blockedApps = cleaned;
    await this.save();
    return structuredClone(this.state);
  }

  async setRetentionDays(days: number): Promise<ActivityMemoryState> {
    await this.load();
    this.state.retentionDays = Math.max(1, Math.min(365, Math.floor(days)));
    await this.save();
    return structuredClone(this.state);
  }

  async setPreference(key: string, value: string): Promise<ActivityMemoryState> {
    await this.load();
    const k = key.trim();
    if (!k) throw new Error("invalid_preference_key");
    this.state.preferences[k] = value.trim();
    await this.save();
    return structuredClone(this.state);
  }

  /** B-002: Capture admission gate (skips paused, idle, locked, private window, blocked apps). */
  async checkAdmission(event: DesktopCaptureEvent): Promise<{ admitted: boolean; reason?: string }> {
    await this.load();
    if (this.state.paused) return { admitted: false, reason: "paused" };
    if (event.idle) return { admitted: false, reason: "idle" };
    if (event.locked) return { admitted: false, reason: "locked" };
    if (event.privateWindow) return { admitted: false, reason: "private_window" };
    const appLower = event.appName.trim().toLowerCase();
    if (this.state.blockedApps.includes(appLower) || DEFAULT_PASSWORD_MANAGERS.has(appLower)) {
      return { admitted: false, reason: "blocked_app" };
    }
    return { admitted: true };
  }

  async ingestEvent(event: DesktopCaptureEvent): Promise<{ admitted: boolean; reason?: string; observation?: ActivityObservation }> {
    const check = await this.checkAdmission(event);
    if (!check.admitted) return check;
    const ts = event.timestamp ?? this.clock().toISOString();
    const obsId = randomUUID();
    const entityIds: string[] = [];
    for (const rawName of event.entities ?? []) {
      const name = rawName.trim();
      if (!name) continue;
      let ent = this.state.entities.find(
        (e) => !e.mergedInto && (e.name.toLowerCase() === name.toLowerCase() || e.aliases.some((a) => a.toLowerCase() === name.toLowerCase())),
      );
      if (!ent) {
        ent = {
          id: randomUUID(),
          name,
          aliases: [],
          kind: "topic",
          mergedInto: null,
          observationIds: [],
        };
        this.state.entities.push(ent);
      }
      if (!ent.observationIds.includes(obsId)) ent.observationIds.push(obsId);
      entityIds.push(ent.id);
    }
    const observation: ActivityObservation = {
      id: obsId,
      timestamp: ts,
      appName: event.appName.trim(),
      windowTitle: event.windowTitle.trim(),
      summary: event.summary.trim(),
      entityIds,
    };
    this.state.observations.unshift(observation);
    await this.save();
    return { admitted: true, observation: structuredClone(observation) };
  }

  async pollDriver(): Promise<{ status: "not_connected" | "no_event" | "skipped" | "recorded"; reason?: string; observation?: ActivityObservation }> {
    if (!this.captureDriver) return { status: "not_connected", reason: "driver_not_connected" };
    const ev = await this.captureDriver.poll();
    if (!ev) return { status: "no_event" };
    const res = await this.ingestEvent(ev);
    if (!res.admitted) return { status: "skipped", reason: res.reason };
    return { status: "recorded", observation: res.observation };
  }

  /** B-020: Enforces retentionDays on raw observations. */
  async pruneExpired(nowIso?: string): Promise<number> {
    await this.load();
    const nowMs = Date.parse(nowIso ?? this.clock().toISOString());
    const cutoff = nowMs - this.state.retentionDays * 86_400_000;
    const before = this.state.observations.length;
    this.state.observations = this.state.observations.filter((o) => Date.parse(o.timestamp) >= cutoff);
    const removed = before - this.state.observations.length;
    if (removed > 0) await this.save();
    return removed;
  }

  /** B-001 & B-020: Builds a bounded day journal & replay summary. */
  async buildDayJournal(datePrefix: string, maxItems = 25): Promise<{
    date: string;
    totalObservations: number;
    entries: ActivityObservation[];
    entities: MemoryEntity[];
    summary: string;
  }> {
    await this.load();
    const matching = this.state.observations
      .filter((o) => o.timestamp.startsWith(datePrefix))
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const bounded = matching.slice(0, Math.max(1, maxItems));
    const activeEntities = this.state.entities.filter((e) => !e.mergedInto);
    const apps = [...new Set(bounded.map((o) => o.appName))];
    const summary = bounded.length
      ? `${datePrefix}: ${matching.length} observations across ${apps.join(", ")}.`
      : `${datePrefix}: no recorded observations.`;
    return {
      date: datePrefix,
      totalObservations: matching.length,
      entries: structuredClone(bounded),
      entities: structuredClone(activeEntities),
      summary,
    };
  }

  /** B-003: Propose an entity merge (NEVER merges automatically). */
  async proposeEntityMerge(sourceEntityId: string, targetEntityId: string, reason: string): Promise<EntityMergeProposal> {
    await this.load();
    if (sourceEntityId === targetEntityId) throw new Error("cannot_merge_same_entity");
    const src = this.state.entities.find((e) => e.id === sourceEntityId && !e.mergedInto);
    const tgt = this.state.entities.find((e) => e.id === targetEntityId && !e.mergedInto);
    if (!src || !tgt) throw new Error("entity_not_found");
    const observationIds = [...new Set([...src.observationIds, ...tgt.observationIds])];
    const proposal: EntityMergeProposal = {
      id: randomUUID(),
      sourceEntityId,
      targetEntityId,
      reason: reason.trim() || `Merge "${src.name}" into "${tgt.name}"`,
      observationIds,
      status: "pending",
      createdAt: this.clock().toISOString(),
    };
    this.state.mergeProposals.unshift(proposal);
    await this.save();
    return structuredClone(proposal);
  }

  /** B-003: Owner accepts merge proposal -> keeps reversible merge record, never deletes old entity. */
  async acceptEntityMerge(proposalId: string): Promise<EntityMergeRecord | null> {
    await this.load();
    const prop = this.state.mergeProposals.find((p) => p.id === proposalId && p.status === "pending");
    if (!prop) return null;
    const src = this.state.entities.find((e) => e.id === prop.sourceEntityId && !e.mergedInto);
    const tgt = this.state.entities.find((e) => e.id === prop.targetEntityId && !e.mergedInto);
    if (!src || !tgt) return null;

    const record: EntityMergeRecord = {
      id: randomUUID(),
      proposalId: prop.id,
      sourceEntityId: src.id,
      targetEntityId: tgt.id,
      previousSourceSnapshot: structuredClone(src),
      previousTargetSnapshot: structuredClone(tgt),
      mergedAt: this.clock().toISOString(),
      undoneAt: null,
    };
    src.mergedInto = tgt.id;
    tgt.aliases = [...new Set([...tgt.aliases, src.name, ...src.aliases])];
    tgt.observationIds = [...new Set([...tgt.observationIds, ...src.observationIds])];
    prop.status = "accepted";
    this.state.mergeHistory.unshift(record);
    await this.save();
    return structuredClone(record);
  }

  /** B-003: Undo a previous entity merge, restoring both entities to their pre-merge state. */
  async undoEntityMerge(mergeId: string): Promise<EntityMergeRecord | null> {
    await this.load();
    const record = this.state.mergeHistory.find((r) => r.id === mergeId && !r.undoneAt);
    if (!record) return null;
    const srcIdx = this.state.entities.findIndex((e) => e.id === record.sourceEntityId);
    const tgtIdx = this.state.entities.findIndex((e) => e.id === record.targetEntityId);
    if (srcIdx === -1 || tgtIdx === -1) return null;
    this.state.entities[srcIdx] = structuredClone(record.previousSourceSnapshot);
    this.state.entities[tgtIdx] = structuredClone(record.previousTargetSnapshot);
    record.undoneAt = this.clock().toISOString();
    await this.save();
    return structuredClone(record);
  }

  /** B-021 & B-027: Reflect generates proposals only; nothing is applied without an explicit owner click. */
  async runReflect(): Promise<ReflectProposal[]> {
    await this.load();
    const created: ReflectProposal[] = [];
    const focusPref = this.state.preferences.focusTopic?.toLowerCase() ?? "";
    const byApp = new Map<string, ActivityObservation[]>();
    for (const obs of this.state.observations) {
      const list = byApp.get(obs.appName) ?? [];
      list.push(obs);
      byApp.set(obs.appName, list);
    }
    for (const [app, list] of byApp.entries()) {
      if (list.length < 2) continue;
      const obsIds = list.slice(0, 5).map((o) => o.id);
      const priorityNote = focusPref && list.some((o) => o.summary.toLowerCase().includes(focusPref))
        ? ` (matches preference: ${this.state.preferences.focusTopic})`
        : "";
      const prop: ReflectProposal = {
        id: randomUUID(),
        title: `Summarize ${app} session (${list.length} observations)${priorityNote}`,
        reason: `Observed ${list.length} activities in ${app}${priorityNote}.`,
        observationIds: obsIds,
        status: "pending",
        createdAt: this.clock().toISOString(),
      };
      this.state.reflectProposals.unshift(prop);
      created.push(prop);
    }
    if (created.length > 0) await this.save();
    return structuredClone(created);
  }

  async decideReflectProposal(id: string, decision: "accepted" | "dismissed"): Promise<ReflectProposal | null> {
    await this.load();
    const prop = this.state.reflectProposals.find((p) => p.id === id && p.status === "pending");
    if (!prop) return null;
    prop.status = decision;
    await this.save();
    return structuredClone(prop);
  }
}

// ── B-009: Scribe (offline spelling, grammar, rewrite, tone, translate) ──────

export interface ScribeSuggestion {
  id: string;
  ruleId: string;
  kind: "spelling" | "grammar" | "style";
  start: number;
  end: number;
  original: string;
  replacement: string;
  reason: string;
}

export interface ScribeModelDriver {
  rewrite(text: string, mode: "shorten" | "formal" | "casual" | "translate", targetLang?: string): Promise<string> | string;
}

interface ScribeRule {
  id: string;
  kind: "spelling" | "grammar" | "style";
  pattern: RegExp;
  replacement: (m: RegExpExecArray) => string;
  reason: string;
}

const LOCAL_SCRIBE_RULES: readonly ScribeRule[] = [
  {
    id: "double-word",
    kind: "grammar",
    pattern: /\b([A-Za-z]+)\s+\1\b/gi,
    replacement: (m) => m[1]!,
    reason: "Repeated consecutive word.",
  },
  {
    id: "spelling-teh",
    kind: "spelling",
    pattern: /\bteh\b/gi,
    replacement: (m) => (m[0]![0] === "T" ? "The" : "the"),
    reason: 'Common typo: "teh" should be "the".',
  },
  {
    id: "spelling-recieve",
    kind: "spelling",
    pattern: /\brecieve\b/gi,
    replacement: (m) => (m[0]![0] === "R" ? "Receive" : "receive"),
    reason: 'Spelling: "i before e except after c" ("receive").',
  },
  {
    id: "spacing-double",
    kind: "style",
    pattern: / {2,}/g,
    replacement: () => " ",
    reason: "Extra spaces between words.",
  },
];

export class ScribeEngine {
  private readonly modelDriver?: ScribeModelDriver;
  private readonly mutedRules = new Set<string>();

  constructor(options: { modelDriver?: ScribeModelDriver; mutedRules?: string[] } = {}) {
    this.modelDriver = options.modelDriver;
    for (const r of options.mutedRules ?? []) this.mutedRules.add(r);
  }

  hasModelDriver(): boolean {
    return this.modelDriver !== undefined;
  }

  muteRule(ruleId: string): void {
    this.mutedRules.add(ruleId);
  }

  unmuteRule(ruleId: string): void {
    this.mutedRules.delete(ruleId);
  }

  getMutedRules(): string[] {
    return [...this.mutedRules].sort();
  }

  check(text: string, extraMuted: string[] = []): { suggestions: ScribeSuggestion[]; offline: true } {
    const muted = new Set([...this.mutedRules, ...extraMuted]);
    const suggestions: ScribeSuggestion[] = [];
    for (const rule of LOCAL_SCRIBE_RULES) {
      if (muted.has(rule.id)) continue;
      const re = new RegExp(rule.pattern.source, rule.pattern.flags);
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        suggestions.push({
          id: `${rule.id}:${m.index}`,
          ruleId: rule.id,
          kind: rule.kind,
          start: m.index,
          end: m.index + m[0].length,
          original: m[0],
          replacement: rule.replacement(m),
          reason: rule.reason,
        });
      }
    }
    suggestions.sort((a, b) => a.start - b.start);
    return { suggestions, offline: true };
  }

  async transform(
    text: string,
    mode: "shorten" | "formal" | "casual" | "translate",
    targetLang?: string,
  ): Promise<{ ok: true; text: string; engine: "local_model" | "local_rules" } | { ok: false; code: "model_not_connected" }> {
    if (this.modelDriver) {
      const out = await this.modelDriver.rewrite(text, mode, targetLang);
      return { ok: true, text: out, engine: "local_model" };
    }
    if (mode === "translate") {
      return { ok: false, code: "model_not_connected" };
    }
    if (mode === "shorten") {
      const collapsed = text.replace(/\s+/g, " ").trim();
      const sentences = collapsed.split(/(?<=[.!?])\s+/);
      return { ok: true, text: sentences.slice(0, Math.max(1, Math.ceil(sentences.length / 2))).join(" "), engine: "local_rules" };
    }
    if (mode === "formal") {
      const formal = text
        .replace(/\bcan't\b/gi, "cannot")
        .replace(/\bwon't\b/gi, "will not")
        .replace(/\bdon't\b/gi, "do not");
      return { ok: true, text: formal, engine: "local_rules" };
    }
    const casual = text
      .replace(/\bcannot\b/gi, "can't")
      .replace(/\bdo not\b/gi, "don't");
    return { ok: true, text: casual, engine: "local_rules" };
  }
}

// ── B-011: Clipboard History with Secret Filter & 30-day Retention ───────────

export interface ClipboardItem {
  id: string;
  text: string;
  sourceApp: string;
  createdAt: string;
}

export interface ClipboardState {
  version: 1;
  retentionDays: number;
  items: ClipboardItem[];
}

export interface ClipboardDriver {
  readText(): Promise<{ text: string; sourceApp: string } | null> | { text: string; sourceApp: string } | null;
}

export class ClipboardHistoryStore {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private readonly driver?: ClipboardDriver;
  private state: ClipboardState = { version: 1, retentionDays: 30, items: [] };
  private loaded = false;

  constructor(options: { filePath?: string; clock?: () => Date; driver?: ClipboardDriver; retentionDays?: number } = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
    this.driver = options.driver;
    if (options.retentionDays) this.state.retentionDays = Math.max(1, Math.min(365, Math.floor(options.retentionDays)));
  }

  hasDriver(): boolean {
    return this.driver !== undefined;
  }

  async load(): Promise<ClipboardState> {
    if (this.loaded) return structuredClone(this.state);
    if (this.filePath) {
      try {
        const raw = JSON.parse(await readFile(this.filePath, "utf8")) as Partial<ClipboardState>;
        this.state = {
          version: 1,
          retentionDays: typeof raw.retentionDays === "number" ? raw.retentionDays : 30,
          items: Array.isArray(raw.items) ? raw.items : [],
        };
      } catch {
        this.state = { version: 1, retentionDays: this.state.retentionDays, items: [] };
      }
    }
    this.loaded = true;
    return structuredClone(this.state);
  }

  private async save(): Promise<void> {
    if (!this.filePath) return;
    await atomicWriteJson(this.filePath, this.state);
  }

  /** B-011: Never stores items from password managers or secret-looking content. */
  async copy(text: string, sourceApp = "unknown"): Promise<{ stored: boolean; reason?: string; item?: ClipboardItem }> {
    await this.load();
    const appLower = sourceApp.trim().toLowerCase();
    if (DEFAULT_PASSWORD_MANAGERS.has(appLower)) {
      return { stored: false, reason: "password_manager" };
    }
    if (!text.trim()) return { stored: false, reason: "empty" };
    if (looksLikeSecret(text)) {
      return { stored: false, reason: "secret_detected" };
    }
    const item: ClipboardItem = {
      id: randomUUID(),
      text,
      sourceApp: sourceApp.trim() || "unknown",
      createdAt: this.clock().toISOString(),
    };
    this.state.items.unshift(item);
    await this.save();
    return { stored: true, item: structuredClone(item) };
  }

  async search(query = ""): Promise<ClipboardItem[]> {
    await this.load();
    const q = query.trim().toLowerCase();
    if (!q) return structuredClone(this.state.items);
    return structuredClone(
      this.state.items.filter((i) => i.text.toLowerCase().includes(q) || i.sourceApp.toLowerCase().includes(q)),
    );
  }

  async delete(id: string): Promise<boolean> {
    await this.load();
    const before = this.state.items.length;
    this.state.items = this.state.items.filter((i) => i.id !== id);
    if (this.state.items.length === before) return false;
    await this.save();
    return true;
  }

  async pruneExpired(nowIso?: string): Promise<number> {
    await this.load();
    const nowMs = Date.parse(nowIso ?? this.clock().toISOString());
    const cutoff = nowMs - this.state.retentionDays * 86_400_000;
    const before = this.state.items.length;
    this.state.items = this.state.items.filter((i) => Date.parse(i.createdAt) >= cutoff);
    const removed = before - this.state.items.length;
    if (removed > 0) await this.save();
    return removed;
  }

  async getState(): Promise<ClipboardState & { driverStatus: "connected" | "not_connected" }> {
    const s = await this.load();
    return { ...s, driverStatus: this.driver ? "connected" : "not_connected" };
  }
}

// ── B-004: Universal Search (meaning + keyword across notes, memory, chats) ──

export interface UniversalSearchDocument {
  id: string;
  source: "note" | "memory" | "chat";
  title: string;
  body: string;
  tags?: string[];
  updatedAt?: string;
}

const SEMANTIC_GROUPS: readonly (readonly string[])[] = [
  ["budget", "finance", "invoice", "cost", "revenue", "money", "payment"],
  ["meeting", "call", "sync", "standup", "transcript", "agenda"],
  ["bug", "crash", "error", "defect", "failure", "regression", "fix"],
  ["deploy", "release", "ship", "rollout", "launch", "build"],
  ["security", "secret", "password", "auth", "token", "encryption", "vault"],
];

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function expandMeaning(tokens: string[]): Set<string> {
  const expanded = new Set(tokens);
  for (const t of tokens) {
    for (const group of SEMANTIC_GROUPS) {
      if (group.includes(t)) {
        for (const syn of group) expanded.add(syn);
      }
    }
  }
  return expanded;
}

export class UniversalSearchIndex {
  private readonly docs = new Map<string, UniversalSearchDocument>();

  upsert(doc: UniversalSearchDocument): void {
    this.docs.set(`${doc.source}:${doc.id}`, structuredClone(doc));
  }

  remove(source: UniversalSearchDocument["source"], id: string): void {
    this.docs.delete(`${source}:${id}`);
  }

  search(query: string, limit = 20): Array<UniversalSearchDocument & { score: number; matchKind: "keyword" | "meaning" }> {
    const qTokens = tokenize(query);
    if (qTokens.length === 0) return [];
    const expanded = expandMeaning(qTokens);
    const results: Array<UniversalSearchDocument & { score: number; matchKind: "keyword" | "meaning" }> = [];
    for (const doc of this.docs.values()) {
      const hay = `${doc.title} ${doc.body} ${(doc.tags ?? []).join(" ")}`;
      const docTokens = new Set(tokenize(hay));
      let keywordHits = 0;
      for (const qt of qTokens) {
        if (docTokens.has(qt) || hay.toLowerCase().includes(qt)) keywordHits++;
      }
      let meaningHits = 0;
      for (const mt of expanded) {
        if (docTokens.has(mt)) meaningHits++;
      }
      if (keywordHits === 0 && meaningHits === 0) continue;
      const score = keywordHits * 3 + meaningHits;
      results.push({
        ...structuredClone(doc),
        score,
        matchKind: keywordHits > 0 ? "keyword" : "meaning",
      });
    }
    results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return results.slice(0, Math.max(1, limit));
  }
}

// ── Native Computer Use (CUA) & Web Use Controller ──────────────────────────

export {
  ComputerUseController,
  DEFAULT_SENSITIVE_WINDOWS,
  detectCuaPlatform,
  type BrowserUseAction,
  type BrowserUseDriver,
  type BrowserUseSnapshot,
  type ComputerUseControllerOptions,
  type CuaAction,
  type CuaAuditEntry,
  type CuaBounds,
  type CuaDriver,
  type CuaElement,
  type CuaErrorCode,
  type CuaPlatform,
  type CuaResult,
  type CuaSnapshot,
} from "./cua.ts";

export {
  createHostClipboardDriver,
  createHostCuaDriver,
  probeBinary,
  runHostCommand,
  type HostClipboardBackend,
  type HostClipboardDriver,
  type HostClipboardDriverOptions,
  type HostClipboardReadResult,
  type HostCommandResult,
  type HostCommandRunner,
  type HostCommandRunnerOptions,
  type HostCuaDriverOptions,
} from "./host-drivers.ts";

import { ComputerUseController } from "./cua.ts";
import { createHostClipboardDriver, createHostCuaDriver, probeBinary } from "./host-drivers.ts";

// ── core/modules sandbox entrypoints ───────────────────────────────────────

export function smoke(): boolean {
  return (
    typeof ActivityMemoryStore === "function" &&
    typeof ScribeEngine === "function" &&
    typeof ClipboardHistoryStore === "function" &&
    typeof UniversalSearchIndex === "function" &&
    typeof ComputerUseController === "function" &&
    typeof probeBinary === "function" &&
    typeof createHostClipboardDriver === "function" &&
    typeof createHostCuaDriver === "function"
  );
}

export async function handle(action: string, payload: Record<string, unknown> | null): Promise<unknown> {
  if (action === "ping") return { module: "caesar-desktop", ok: true };
  if (action === "scribe_check" && typeof payload?.text === "string") {
    const scribe = new ScribeEngine();
    return scribe.check(payload.text);
  }
  if (action === "secret_check" && typeof payload?.text === "string") {
    return { secret: looksLikeSecret(payload.text) };
  }
  return { module: "caesar-desktop", action, ok: true };
}
