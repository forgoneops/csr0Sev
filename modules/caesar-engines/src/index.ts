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

const SECRET_REDACT_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(bearer|token|api[_-]?key|password|secret)(\s*[:=]\s*["']?)[A-Za-z0-9._+/=-]{10,}/gi,
];

export function scrubSecrets(text: string): { scrubbed: string; redacted: boolean } {
  let out = text;
  let redacted = false;
  for (const re of SECRET_REDACT_PATTERNS) {
    const next = out.replace(re, "[REDACTED]");
    if (next !== out) {
      redacted = true;
      out = next;
    }
  }
  return { scrubbed: out, redacted };
}

// ── Local Engine Registry (injected drivers only; no downloads/shell/net) ────

export type EngineKind = "llm" | "stt" | "tts" | "embeddings" | "vision";

export interface LocalModelSpec {
  id: string;
  kind: EngineKind;
  name: string;
  format: string;
  sizeBytes: number;
  spdxLicense: string;
  agplCompatible: boolean;
  loaded: boolean;
}

export interface EngineRuntimeDriver {
  readonly id: string;
  readonly kind: EngineKind;
  loadModel(modelId: string): Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
  unloadModel(modelId: string): Promise<{ ok: boolean }> | { ok: boolean };
  infer(modelId: string, input: Record<string, unknown>): Promise<{ ok: true; output: unknown } | { ok: false; error: string }> | { ok: true; output: unknown } | { ok: false; error: string };
}

export interface HardwareBudget {
  ramBytes: number;
  vramBytes?: number;
}

export class LocalEngineRegistry {
  private readonly drivers = new Map<EngineKind, EngineRuntimeDriver>();
  private readonly models = new Map<string, LocalModelSpec>();

  constructor(options: { drivers?: EngineRuntimeDriver[]; models?: LocalModelSpec[] } = {}) {
    for (const d of options.drivers ?? []) this.drivers.set(d.kind, d);
    for (const m of options.models ?? []) this.models.set(m.id, structuredClone(m));
  }

  registerDriver(driver: EngineRuntimeDriver): void {
    this.drivers.set(driver.kind, driver);
  }

  hasDriver(kind: EngineKind): boolean {
    return this.drivers.has(kind);
  }

  registerModel(spec: Omit<LocalModelSpec, "agplCompatible" | "loaded"> & { loaded?: boolean }): LocalModelSpec {
    const agplCompatible = isAgplCompatibleSpdx(spec.spdxLicense);
    const full: LocalModelSpec = {
      ...spec,
      agplCompatible,
      loaded: Boolean(spec.loaded),
    };
    this.models.set(full.id, full);
    return structuredClone(full);
  }

  listModels(): LocalModelSpec[] {
    return [...this.models.values()].map((m) => structuredClone(m));
  }

  checkHardwareFit(modelId: string, budget: HardwareBudget): { fits: boolean; reason: string } {
    const model = this.models.get(modelId);
    if (!model) return { fits: false, reason: "model_not_found" };
    const available = Math.max(budget.ramBytes, budget.vramBytes ?? 0);
    // Reserve ~20% headroom for runtime KV cache / buffers
    const required = Math.ceil(model.sizeBytes * 1.2);
    if (required > available) {
      return { fits: false, reason: `requires_${required}_bytes_available_${available}` };
    }
    return { fits: true, reason: "within_budget" };
  }

  status(): {
    engines: Array<{ kind: EngineKind; state: "connected" | "not_connected"; driverId: string | null }>;
    models: LocalModelSpec[];
  } {
    const kinds: EngineKind[] = ["llm", "stt", "tts", "embeddings", "vision"];
    return {
      engines: kinds.map((kind) => {
        const d = this.drivers.get(kind);
        return { kind, state: d ? "connected" : "not_connected", driverId: d?.id ?? null };
      }),
      models: this.listModels(),
    };
  }

  async loadModel(modelId: string): Promise<{ ok: boolean; state: "loaded" | "not_connected" | "error"; error?: string }> {
    const model = this.models.get(modelId);
    if (!model) return { ok: false, state: "error", error: "model_not_found" };
    if (!model.agplCompatible) return { ok: false, state: "error", error: "license_incompatible_with_agpl3" };
    const driver = this.drivers.get(model.kind);
    if (!driver) return { ok: false, state: "not_connected", error: "driver_not_connected" };
    const res = await driver.loadModel(modelId);
    if (!res.ok) return { ok: false, state: "error", error: res.error ?? "load_failed" };
    model.loaded = true;
    return { ok: true, state: "loaded" };
  }

  async infer(
    modelId: string,
    input: Record<string, unknown>,
  ): Promise<{ ok: true; output: unknown } | { ok: false; state: "not_connected" | "error"; error: string }> {
    const model = this.models.get(modelId);
    if (!model) return { ok: false, state: "error", error: "model_not_found" };
    const driver = this.drivers.get(model.kind);
    if (!driver) return { ok: false, state: "not_connected", error: "driver_not_connected" };
    if (!model.loaded) return { ok: false, state: "error", error: "model_not_loaded" };
    const res = await driver.infer(modelId, input);
    if (!res.ok) return { ok: false, state: "error", error: res.error };
    return { ok: true, output: res.output };
  }
}

// ── B-022: Open Licence List & AGPL-3.0-or-later Compliance Gate ─────────────

export const AGPL3_COMPATIBLE_SPDX = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "MPL-2.0",
  "LGPL-2.1-or-later",
  "LGPL-3.0-or-later",
  "GPL-3.0-or-later",
  "AGPL-3.0-or-later",
  "CC0-1.0",
  "Unlicense",
]);

export function isAgplCompatibleSpdx(spdx: string): boolean {
  return AGPL3_COMPATIBLE_SPDX.has(spdx.trim());
}

export interface LicenseInventoryEntry {
  name: string;
  kind: "dependency" | "model" | "binary";
  spdx: string;
  version?: string;
}

export class LicenseComplianceRegistry {
  private readonly entries = new Map<string, LicenseInventoryEntry>();

  constructor(initial: LicenseInventoryEntry[] = []) {
    for (const e of initial) this.register(e);
  }

  register(entry: LicenseInventoryEntry): void {
    this.entries.set(`${entry.kind}:${entry.name}`, structuredClone(entry));
  }

  /** B-022: No Pro gating or license keys; all features are AGPL-3.0-or-later open. */
  evaluateCompliance(): {
    productLicense: "AGPL-3.0-or-later";
    proGating: false;
    compliant: boolean;
    entries: Array<LicenseInventoryEntry & { compatible: boolean }>;
    violations: Array<LicenseInventoryEntry & { reason: string }>;
  } {
    const entries: Array<LicenseInventoryEntry & { compatible: boolean }> = [];
    const violations: Array<LicenseInventoryEntry & { reason: string }> = [];
    for (const e of this.entries.values()) {
      const compatible = isAgplCompatibleSpdx(e.spdx);
      entries.push({ ...structuredClone(e), compatible });
      if (!compatible) {
        violations.push({ ...structuredClone(e), reason: `SPDX "${e.spdx}" is not in AGPL-3.0-or-later allowlist` });
      }
    }
    return {
      productLicense: "AGPL-3.0-or-later",
      proGating: false,
      compliant: violations.length === 0,
      entries,
      violations,
    };
  }
}

// ── B-029: AI Activity Audit Log (who, what, when, provenance; zero secrets) ─

export interface AiActivityRecord {
  id: string;
  timestamp: string;
  agentId: string;
  action: string;
  provenance: string;
  summary: string;
  targetNote?: string;
  approvalId?: string;
  redacted?: boolean;
}

export interface AiActivityLogState {
  version: 1;
  records: AiActivityRecord[];
}

export class AiActivityLog {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private state: AiActivityLogState = { version: 1, records: [] };
  private loaded = false;

  constructor(options: { filePath?: string; clock?: () => Date } = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
  }

  async load(): Promise<AiActivityLogState> {
    if (this.loaded) return structuredClone(this.state);
    if (this.filePath) {
      try {
        const raw = JSON.parse(await readFile(this.filePath, "utf8")) as Partial<AiActivityLogState>;
        this.state = {
          version: 1,
          records: Array.isArray(raw.records) ? raw.records : [],
        };
      } catch {
        this.state = { version: 1, records: [] };
      }
    }
    this.loaded = true;
    return structuredClone(this.state);
  }

  private async save(): Promise<void> {
    if (!this.filePath) return;
    await atomicWriteJson(this.filePath, this.state);
  }

  async record(input: {
    agentId: string;
    action: string;
    provenance: string;
    summary: string;
    targetNote?: string;
    approvalId?: string;
  }): Promise<AiActivityRecord> {
    await this.load();
    const { scrubbed, redacted } = scrubSecrets(input.summary);
    const entry: AiActivityRecord = {
      id: randomUUID(),
      timestamp: this.clock().toISOString(),
      agentId: input.agentId.trim() || "unknown",
      action: input.action.trim() || "action",
      provenance: input.provenance.trim() || "local",
      summary: scrubbed,
      ...(input.targetNote ? { targetNote: input.targetNote.trim() } : {}),
      ...(input.approvalId ? { approvalId: input.approvalId.trim() } : {}),
      ...(redacted ? { redacted: true } : {}),
    };
    this.state.records.unshift(entry);
    await this.save();
    return structuredClone(entry);
  }

  async query(filter: { agentId?: string; targetNote?: string; approvalId?: string } = {}): Promise<AiActivityRecord[]> {
    await this.load();
    return structuredClone(
      this.state.records.filter((r) => {
        if (filter.agentId && r.agentId !== filter.agentId) return false;
        if (filter.targetNote && r.targetNote !== filter.targetNote) return false;
        if (filter.approvalId && r.approvalId !== filter.approvalId) return false;
        return true;
      }),
    );
  }

  async exportJson(): Promise<string> {
    await this.load();
    return JSON.stringify(this.state, null, 2);
  }
}

// ── B-156: Privacy & Zero-Ad Gate ────────────────────────────────────────────

const BLOCKED_AD_DOMAINS = [
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "adservice.google.com",
  "ads.facebook.com",
  "adnxs.com",
  "taboola.com",
  "outbrain.com",
  "criteo.com",
];

const AD_MARKER_PATTERNS: readonly RegExp[] = [
  /googlesyndication\.com/i,
  /doubleclick\.net/i,
  /\bsponsored[_-]?prompt\b/i,
  /\bad[_-]?network[_-]?sdk\b/i,
  /\bad[_-]?profiling\b/i,
];

export function evaluatePrivacyAdGate(input: { urls?: string[]; payloads?: string[] }): {
  passed: boolean;
  violations: Array<{ kind: "ad_endpoint" | "ad_marker"; value: string }>;
} {
  const violations: Array<{ kind: "ad_endpoint" | "ad_marker"; value: string }> = [];
  for (const rawUrl of input.urls ?? []) {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (BLOCKED_AD_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) {
        violations.push({ kind: "ad_endpoint", value: rawUrl });
      }
    } catch {
      // Non-URL strings checked below if passed in payloads
    }
  }
  for (const text of input.payloads ?? []) {
    for (const re of AD_MARKER_PATTERNS) {
      if (re.test(text)) {
        violations.push({ kind: "ad_marker", value: re.source });
      }
    }
  }
  return { passed: violations.length === 0, violations };
}

// ── core/modules sandbox entrypoints ───────────────────────────────────────

export function smoke(): boolean {
  return (
    typeof LocalEngineRegistry === "function" &&
    typeof LicenseComplianceRegistry === "function" &&
    typeof AiActivityLog === "function" &&
    typeof evaluatePrivacyAdGate === "function"
  );
}

export async function handle(action: string, payload: Record<string, unknown> | null): Promise<unknown> {
  if (action === "ping") return { module: "caesar-engines", ok: true };
  if (action === "privacy_gate") {
    const urls = Array.isArray(payload?.urls) ? payload.urls.filter((u): u is string => typeof u === "string") : [];
    const payloads = Array.isArray(payload?.payloads) ? payload.payloads.filter((p): p is string => typeof p === "string") : [];
    return evaluatePrivacyAdGate({ urls, payloads });
  }
  if (action === "license_check" && typeof payload?.spdx === "string") {
    return { spdx: payload.spdx, compatible: isAgplCompatibleSpdx(payload.spdx) };
  }
  return { module: "caesar-engines", action, ok: true };
}
