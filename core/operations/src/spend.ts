import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export interface ModelRate {
  inputPer1MUsd: number;
  outputPer1MUsd: number;
  local?: boolean;
}

export interface SpendRecord {
  id: string;
  connectorId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  recordedAt: string;
}

export interface ConnectorSpendSummary {
  connectorId: string;
  tokens: number;
  costUsd: number;
  calls: number;
}

export type SpendAlertLevel = "ok" | "warning" | "exceeded";

export interface SpendSummary {
  todayUsd: number;
  weekUsd: number;
  monthUsd: number;
  todayPln: number;
  monthPln: number;
  plnRate: number;
  monthlyBudgetUsd: number | null;
  budgetUsedPercent: number | null;
  alert: SpendAlertLevel;
  byConnector: ConnectorSpendSummary[];
}

export interface RecordSpendInput {
  connectorId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  recordedAt?: string;
}

export interface SpendTrackerOptions {
  filePath?: string;
  plnRate?: number;
  monthlyBudgetUsd?: number | null;
  warningThreshold?: number;
  maxRecords?: number;
  rates?: Record<string, ModelRate>;
  clock?: () => number;
}

interface PersistedSpendState {
  version: 1;
  monthlyBudgetUsd: number | null;
  records: SpendRecord[];
}

export class SpendValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SpendValidationError";
    this.code = code;
  }
}

export const LOCAL_FREE_RATE: ModelRate = Object.freeze({
  inputPer1MUsd: 0,
  outputPer1MUsd: 0,
  local: true,
});

export const FALLBACK_CLOUD_RATE: ModelRate = Object.freeze({
  inputPer1MUsd: 3.0,
  outputPer1MUsd: 15.0,
});

export const DEFAULT_MODEL_RATES: Readonly<Record<string, ModelRate>> = Object.freeze({
  // Local / zero-cost runtimes
  local: LOCAL_FREE_RATE,
  ollama: LOCAL_FREE_RATE,
  hermes: LOCAL_FREE_RATE,

  // Claude family
  "claude-opus-4": { inputPer1MUsd: 15.0, outputPer1MUsd: 75.0 },
  "claude-sonnet-4": { inputPer1MUsd: 3.0, outputPer1MUsd: 15.0 },
  "claude-haiku-4": { inputPer1MUsd: 0.8, outputPer1MUsd: 4.0 },
  "claude-3-5-sonnet": { inputPer1MUsd: 3.0, outputPer1MUsd: 15.0 },
  "claude-3-5-haiku": { inputPer1MUsd: 0.8, outputPer1MUsd: 4.0 },
  claude: { inputPer1MUsd: 3.0, outputPer1MUsd: 15.0 },

  // Codex / OpenAI family
  codex: { inputPer1MUsd: 2.5, outputPer1MUsd: 10.0 },
  "codex-mini": { inputPer1MUsd: 1.5, outputPer1MUsd: 6.0 },
  "gpt-5": { inputPer1MUsd: 2.5, outputPer1MUsd: 10.0 },
  "gpt-4o": { inputPer1MUsd: 2.5, outputPer1MUsd: 10.0 },
  "gpt-4o-mini": { inputPer1MUsd: 0.15, outputPer1MUsd: 0.6 },
  o3: { inputPer1MUsd: 2.0, outputPer1MUsd: 8.0 },
  "o4-mini": { inputPer1MUsd: 1.1, outputPer1MUsd: 4.4 },

  // Grok family
  "grok-4": { inputPer1MUsd: 3.0, outputPer1MUsd: 15.0 },
  "grok-3": { inputPer1MUsd: 3.0, outputPer1MUsd: 15.0 },
  "grok-3-mini": { inputPer1MUsd: 0.3, outputPer1MUsd: 0.5 },
  grok: { inputPer1MUsd: 3.0, outputPer1MUsd: 15.0 },

  // Agy / Gemini family
  agy: { inputPer1MUsd: 1.25, outputPer1MUsd: 10.0 },
  "agy-flash": { inputPer1MUsd: 0.15, outputPer1MUsd: 0.6 },
  "gemini-2.5-pro": { inputPer1MUsd: 1.25, outputPer1MUsd: 10.0 },
  "gemini-2.5-flash": { inputPer1MUsd: 0.15, outputPer1MUsd: 0.6 },
  gemini: { inputPer1MUsd: 1.25, outputPer1MUsd: 10.0 },
});

const LOCAL_PREFIXES = ["local/", "local:", "ollama/", "ollama:", "hermes/", "hermes:", "hermes-"];
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_PLN_RATE = 4.0;
const DEFAULT_WARNING_THRESHOLD = 0.8;
const DEFAULT_MAX_RECORDS = 10_000;

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function resolveModelRate(
  modelId: string,
  customRates?: Readonly<Record<string, ModelRate>>,
): ModelRate {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return FALLBACK_CLOUD_RATE;

  if (customRates) {
    if (customRates[modelId]) return customRates[modelId]!;
    if (customRates[normalized]) return customRates[normalized]!;
  }

  if (DEFAULT_MODEL_RATES[normalized]) {
    return DEFAULT_MODEL_RATES[normalized]!;
  }

  for (const prefix of LOCAL_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return LOCAL_FREE_RATE;
    }
  }
  if (normalized === "local" || normalized === "ollama" || normalized === "hermes") {
    return LOCAL_FREE_RATE;
  }

  // Longest-prefix match against custom rates, then default rates.
  const searchMaps: Array<Readonly<Record<string, ModelRate>>> = customRates
    ? [customRates, DEFAULT_MODEL_RATES]
    : [DEFAULT_MODEL_RATES];

  let bestKey = "";
  let bestRate: ModelRate | null = null;
  for (const map of searchMaps) {
    for (const [key, rate] of Object.entries(map)) {
      const k = key.toLowerCase();
      if (normalized.startsWith(k) && k.length > bestKey.length) {
        bestKey = k;
        bestRate = rate;
      }
    }
  }
  if (bestRate) return bestRate;

  // Family substring fallbacks for provider-prefixed IDs like "anthropic/claude-sonnet-4-5"
  if (normalized.includes("ollama") || normalized.includes("hermes") || normalized.includes("local")) {
    return LOCAL_FREE_RATE;
  }
  if (normalized.includes("claude")) {
    if (normalized.includes("opus")) return DEFAULT_MODEL_RATES["claude-opus-4"]!;
    if (normalized.includes("haiku")) return DEFAULT_MODEL_RATES["claude-haiku-4"]!;
    return DEFAULT_MODEL_RATES.claude!;
  }
  if (normalized.includes("codex")) {
    if (normalized.includes("mini")) return DEFAULT_MODEL_RATES["codex-mini"]!;
    return DEFAULT_MODEL_RATES.codex!;
  }
  if (normalized.includes("grok")) {
    if (normalized.includes("mini") || normalized.includes("fast")) return DEFAULT_MODEL_RATES["grok-3-mini"]!;
    return DEFAULT_MODEL_RATES.grok!;
  }
  if (normalized.includes("agy") || normalized.includes("gemini")) {
    if (normalized.includes("flash")) return DEFAULT_MODEL_RATES["gemini-2.5-flash"]!;
    return DEFAULT_MODEL_RATES.agy!;
  }
  if (normalized.includes("gpt-4o-mini")) return DEFAULT_MODEL_RATES["gpt-4o-mini"]!;
  if (normalized.includes("gpt-")) return DEFAULT_MODEL_RATES["gpt-4o"]!;

  return FALLBACK_CLOUD_RATE;
}

export function estimateCostUsd(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  customRates?: Readonly<Record<string, ModelRate>>,
): number {
  const rate = resolveModelRate(modelId, customRates);
  if (rate.local) return 0;
  const inputCost = (inputTokens / 1_000_000) * rate.inputPer1MUsd;
  const outputCost = (outputTokens / 1_000_000) * rate.outputPer1MUsd;
  return round6(inputCost + outputCost);
}

function isValidSpendRecord(value: unknown): value is SpendRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    rec.id.length > 0 &&
    typeof rec.connectorId === "string" &&
    rec.connectorId.length > 0 &&
    typeof rec.modelId === "string" &&
    rec.modelId.length > 0 &&
    typeof rec.inputTokens === "number" &&
    Number.isFinite(rec.inputTokens) &&
    rec.inputTokens >= 0 &&
    typeof rec.outputTokens === "number" &&
    Number.isFinite(rec.outputTokens) &&
    rec.outputTokens >= 0 &&
    typeof rec.costUsd === "number" &&
    Number.isFinite(rec.costUsd) &&
    rec.costUsd >= 0 &&
    typeof rec.recordedAt === "string" &&
    !Number.isNaN(Date.parse(rec.recordedAt))
  );
}

export class SpendTracker {
  private readonly filePath?: string;
  private readonly plnRate: number;
  private readonly warningThreshold: number;
  private readonly maxRecords: number;
  private readonly rates?: Record<string, ModelRate>;
  private readonly clock: () => number;

  private monthlyBudgetUsd: number | null;
  private records: SpendRecord[] = [];
  private writeQueue: Promise<void> = Promise.resolve();
  private _recoveredFromCorrupt = false;

  constructor(options: SpendTrackerOptions = {}) {
    this.filePath = options.filePath;
    this.plnRate =
      typeof options.plnRate === "number" && Number.isFinite(options.plnRate) && options.plnRate > 0
        ? options.plnRate
        : DEFAULT_PLN_RATE;
    this.monthlyBudgetUsd =
      options.monthlyBudgetUsd !== undefined && options.monthlyBudgetUsd !== null
        ? options.monthlyBudgetUsd
        : null;
    this.warningThreshold =
      typeof options.warningThreshold === "number" &&
      Number.isFinite(options.warningThreshold) &&
      options.warningThreshold > 0 &&
      options.warningThreshold < 1
        ? options.warningThreshold
        : DEFAULT_WARNING_THRESHOLD;
    this.maxRecords =
      typeof options.maxRecords === "number" && Number.isInteger(options.maxRecords) && options.maxRecords > 0
        ? options.maxRecords
        : DEFAULT_MAX_RECORDS;
    this.rates = options.rates;
    this.clock = options.clock ?? Date.now;
  }

  get recoveredFromCorrupt(): boolean {
    return this._recoveredFromCorrupt;
  }

  getMonthlyBudgetUsd(): number | null {
    return this.monthlyBudgetUsd;
  }

  async load(): Promise<void> {
    this._recoveredFromCorrupt = false;
    if (!this.filePath) return;

    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        this.records = [];
        return;
      }
      throw err;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.records = [];
      this.monthlyBudgetUsd = null;
      this._recoveredFromCorrupt = true;
      return;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      this.records = [];
      this.monthlyBudgetUsd = null;
      this._recoveredFromCorrupt = true;
      return;
    }

    const obj = parsed as Record<string, unknown>;
    if (!Array.isArray(obj.records)) {
      this.records = [];
      this.monthlyBudgetUsd = null;
      this._recoveredFromCorrupt = true;
      return;
    }

    if (obj.monthlyBudgetUsd === null || obj.monthlyBudgetUsd === undefined) {
      this.monthlyBudgetUsd = null;
    } else if (
      typeof obj.monthlyBudgetUsd === "number" &&
      Number.isFinite(obj.monthlyBudgetUsd) &&
      obj.monthlyBudgetUsd > 0
    ) {
      this.monthlyBudgetUsd = obj.monthlyBudgetUsd;
    } else {
      this.monthlyBudgetUsd = null;
    }

    const validRecords: SpendRecord[] = [];
    for (const item of obj.records) {
      if (isValidSpendRecord(item)) {
        validRecords.push({
          id: item.id,
          connectorId: item.connectorId,
          modelId: item.modelId,
          inputTokens: item.inputTokens,
          outputTokens: item.outputTokens,
          costUsd: item.costUsd,
          recordedAt: item.recordedAt,
        });
      }
    }

    this.records = validRecords.slice(-this.maxRecords);
  }

  async record(input: RecordSpendInput): Promise<SpendRecord> {
    if (!input || typeof input !== "object") {
      throw new SpendValidationError("invalid_record", "Spend input must be an object.");
    }
    const connectorId = typeof input.connectorId === "string" ? input.connectorId.trim() : "";
    if (!connectorId) {
      throw new SpendValidationError("invalid_connector", "connectorId must be a non-empty string.");
    }
    const modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
    if (!modelId) {
      throw new SpendValidationError("invalid_model", "modelId must be a non-empty string.");
    }
    if (typeof input.inputTokens !== "number" || !Number.isFinite(input.inputTokens) || input.inputTokens < 0) {
      throw new SpendValidationError("invalid_tokens", "inputTokens must be a non-negative finite number.");
    }
    if (typeof input.outputTokens !== "number" || !Number.isFinite(input.outputTokens) || input.outputTokens < 0) {
      throw new SpendValidationError("invalid_tokens", "outputTokens must be a non-negative finite number.");
    }

    let costUsd: number;
    if (input.costUsd !== undefined) {
      if (typeof input.costUsd !== "number" || !Number.isFinite(input.costUsd) || input.costUsd < 0) {
        throw new SpendValidationError("invalid_cost", "costUsd must be a non-negative finite number.");
      }
      costUsd = round6(input.costUsd);
    } else {
      costUsd = estimateCostUsd(modelId, input.inputTokens, input.outputTokens, this.rates);
    }

    let recordedAt: string;
    if (input.recordedAt !== undefined) {
      if (typeof input.recordedAt !== "string" || Number.isNaN(Date.parse(input.recordedAt))) {
        throw new SpendValidationError("invalid_timestamp", "recordedAt must be a valid ISO timestamp.");
      }
      recordedAt = new Date(input.recordedAt).toISOString();
    } else {
      recordedAt = new Date(this.clock()).toISOString();
    }

    const record: SpendRecord = {
      id: `spend_${randomUUID()}`,
      connectorId,
      modelId,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      costUsd,
      recordedAt,
    };

    this.records.push(record);
    if (this.records.length > this.maxRecords) {
      this.records = this.records.slice(-this.maxRecords);
    }

    await this.persist();
    return { ...record };
  }

  async setBudget(monthlyBudgetUsd: number | null): Promise<number | null> {
    if (monthlyBudgetUsd !== null) {
      if (typeof monthlyBudgetUsd !== "number" || !Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd <= 0) {
        throw new SpendValidationError(
          "invalid_budget",
          "monthlyBudgetUsd must be a positive finite number or null.",
        );
      }
      this.monthlyBudgetUsd = round6(monthlyBudgetUsd);
    } else {
      this.monthlyBudgetUsd = null;
    }

    await this.persist();
    return this.monthlyBudgetUsd;
  }

  listRecent(limit = 50): SpendRecord[] {
    const safeLimit =
      typeof limit === "number" && Number.isFinite(limit) && limit > 0
        ? Math.min(Math.floor(limit), this.maxRecords)
        : 50;
    const slice = this.records.slice(-safeLimit).reverse();
    return slice.map((r) => ({ ...r }));
  }

  summary(now?: Date | number | string): SpendSummary {
    const nowDate = now !== undefined ? new Date(now) : new Date(this.clock());
    const nowMs = nowDate.getTime();

    const startOfDayMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
    const startOfWeekMs = nowMs - 7 * MS_PER_DAY;
    const startOfMonthMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1);

    let todayUsd = 0;
    let weekUsd = 0;
    let monthUsd = 0;

    const connectorMap = new Map<string, ConnectorSpendSummary>();

    for (const rec of this.records) {
      const ts = Date.parse(rec.recordedAt);
      if (Number.isNaN(ts) || ts > nowMs) continue;

      if (ts >= startOfDayMs) {
        todayUsd += rec.costUsd;
      }
      if (ts >= startOfWeekMs) {
        weekUsd += rec.costUsd;
      }
      if (ts >= startOfMonthMs) {
        monthUsd += rec.costUsd;
        const existing = connectorMap.get(rec.connectorId);
        const tokens = rec.inputTokens + rec.outputTokens;
        if (existing) {
          existing.tokens += tokens;
          existing.costUsd = round6(existing.costUsd + rec.costUsd);
          existing.calls += 1;
        } else {
          connectorMap.set(rec.connectorId, {
            connectorId: rec.connectorId,
            tokens,
            costUsd: round6(rec.costUsd),
            calls: 1,
          });
        }
      }
    }

    todayUsd = round6(todayUsd);
    weekUsd = round6(weekUsd);
    monthUsd = round6(monthUsd);

    const todayPln = round4(todayUsd * this.plnRate);
    const monthPln = round4(monthUsd * this.plnRate);

    let budgetUsedPercent: number | null = null;
    let alert: SpendAlertLevel = "ok";

    if (this.monthlyBudgetUsd !== null && this.monthlyBudgetUsd > 0) {
      const ratio = monthUsd / this.monthlyBudgetUsd;
      budgetUsedPercent = round2(ratio * 100);
      if (ratio >= 1) {
        alert = "exceeded";
      } else if (ratio >= this.warningThreshold) {
        alert = "warning";
      }
    }

    const byConnector = Array.from(connectorMap.values()).sort((a, b) => {
      if (b.costUsd !== a.costUsd) return b.costUsd - a.costUsd;
      return a.connectorId.localeCompare(b.connectorId);
    });

    return {
      todayUsd,
      weekUsd,
      monthUsd,
      todayPln,
      monthPln,
      plnRate: this.plnRate,
      monthlyBudgetUsd: this.monthlyBudgetUsd,
      budgetUsedPercent,
      alert,
      byConnector,
    };
  }

  private persist(): Promise<void> {
    if (!this.filePath) return Promise.resolve();

    const targetPath = this.filePath;
    const payload = JSON.stringify(
      {
        version: 1,
        monthlyBudgetUsd: this.monthlyBudgetUsd,
        records: this.records,
      } satisfies PersistedSpendState,
      null,
      2,
    );

    const writeOp = this.writeQueue.then(async () => {
      await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
      const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
      let handle: Awaited<ReturnType<typeof open>> | null = null;
      try {
        handle = await open(tmpPath, "wx", 0o600);
        await handle.writeFile(payload, "utf8");
        await handle.sync();
        await handle.close();
        handle = null;
        await chmod(tmpPath, 0o600);
        await rename(tmpPath, targetPath);
      } catch (err) {
        if (handle) {
          await handle.close().catch(() => {});
        }
        await unlink(tmpPath).catch(() => {});
        throw err;
      }
    });

    this.writeQueue = writeOp.catch(() => {});
    return writeOp;
  }
}
