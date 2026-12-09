import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";

// ── 1. Business Page (A-117, A-244, A-284) ─────────────────────────────────

export type BusinessMetricDomain = "overview" | "finances" | "progress" | "reach";

export interface SourcedFigure {
  key: string;
  label: string;
  domain: BusinessMetricDomain;
  state: "connected" | "not_connected";
  value: number | null;
  unit: string;
  source: string | null;
  updatedAt: string | null;
}

export interface FinanceEntry {
  id: string;
  date: string;
  label: string;
  amount: number;
  currency: string;
  category: string;
  source: string;
  batchId?: string;
}

export interface FinanceTarget {
  id: string;
  label: string;
  targetAmount: number;
  currency: string;
  source: string;
}

export interface CsvImportPreview {
  previewId: string;
  filename: string;
  entries: Omit<FinanceEntry, "id" | "batchId">[];
  skippedRows: number;
}

export type BusinessStage = "idea" | "building" | "launched" | "scaling";

export interface BusinessCard {
  brandName: string;
  tagline: string;
  offer: string;
  positioning: string;
  website: string;
  contact: string;
  stage: BusinessStage;
  updatedAt: string | null;
}

export type GoalHorizon = "weekly" | "monthly" | "quarterly" | "yearly";
export type GoalStatus = "active" | "done" | "paused";

export interface GoalMilestone {
  id: string;
  title: string;
  done: boolean;
}

export interface BusinessGoal {
  id: string;
  title: string;
  horizon: GoalHorizon;
  progress: number;
  status: GoalStatus;
  milestones: GoalMilestone[];
  updatedAt: string;
}

export interface AudienceSegment {
  id: string;
  name: string;
  painPoints: string[];
  channels: string[];
  estimatedReach: number;
  notes: string;
  updatedAt: string;
}

export type SetupChecklistItemId =
  | "business_card"
  | "first_goal"
  | "first_audience"
  | "finance_source"
  | "primary_channel";

export interface SetupChecklistItem {
  id: SetupChecklistItemId;
  label: string;
  done: boolean;
  updatedAt: string | null;
}

export interface BusinessState {
  version: 1;
  figures: Record<string, SourcedFigure>;
  finances: FinanceEntry[];
  targets: FinanceTarget[];
  importHistory: Array<{ batchId: string; filename: string; count: number; importedAt: string }>;
  businessCard: BusinessCard;
  goals: BusinessGoal[];
  audience: AudienceSegment[];
  setupChecklist: SetupChecklistItem[];
}

const VALID_STAGES = new Set<BusinessStage>(["idea", "building", "launched", "scaling"]);
const VALID_HORIZONS = new Set<GoalHorizon>(["weekly", "monthly", "quarterly", "yearly"]);
const VALID_GOAL_STATUSES = new Set<GoalStatus>(["active", "done", "paused"]);

const DEFAULT_METRICS: Array<{ key: string; label: string; domain: BusinessMetricDomain; unit: string }> = [
  { key: "monthly_revenue", label: "Monthly revenue", domain: "finances", unit: "PLN" },
  { key: "monthly_expenses", label: "Monthly expenses", domain: "finances", unit: "PLN" },
  { key: "active_projects", label: "Active projects", domain: "progress", unit: "count" },
  { key: "milestones_done", label: "Milestones completed", domain: "progress", unit: "count" },
  { key: "audience_reach", label: "Watched audience reach", domain: "reach", unit: "people" },
  { key: "inbound_leads", label: "Inbound leads", domain: "overview", unit: "count" },
];

const DEFAULT_SETUP_CHECKLIST: Array<{ id: SetupChecklistItemId; label: string }> = [
  { id: "business_card", label: "Complete your business card" },
  { id: "first_goal", label: "Set your first business goal" },
  { id: "first_audience", label: "Define your first audience segment" },
  { id: "finance_source", label: "Connect or import a finance source" },
  { id: "primary_channel", label: "Configure your primary outreach channel" },
];

function defaultBusinessCard(): BusinessCard {
  return {
    brandName: "",
    tagline: "",
    offer: "",
    positioning: "",
    website: "",
    contact: "",
    stage: "idea",
    updatedAt: null,
  };
}

function defaultSetupChecklist(): SetupChecklistItem[] {
  return DEFAULT_SETUP_CHECKLIST.map((item) => ({
    id: item.id,
    label: item.label,
    done: false,
    updatedAt: null,
  }));
}

function normalizeStringList(items?: string[]): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeMilestones(
  items?: Array<string | { id?: string; title: string; done?: boolean }>,
): GoalMilestone[] {
  if (!Array.isArray(items)) return [];
  const out: GoalMilestone[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const title = item.trim();
      if (title) out.push({ id: randomUUID(), title, done: false });
    } else if (item && typeof item === "object") {
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (title) {
        out.push({
          id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : randomUUID(),
          title,
          done: Boolean(item.done),
        });
      }
    }
  }
  return out;
}

function initialBusinessState(): BusinessState {
  const figures: Record<string, SourcedFigure> = {};
  for (const m of DEFAULT_METRICS) {
    figures[m.key] = {
      key: m.key,
      label: m.label,
      domain: m.domain,
      state: "not_connected",
      value: null,
      unit: m.unit,
      source: null,
      updatedAt: null,
    };
  }
  return {
    version: 1,
    figures,
    finances: [],
    targets: [],
    importHistory: [],
    businessCard: defaultBusinessCard(),
    goals: [],
    audience: [],
    setupChecklist: defaultSetupChecklist(),
  };
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${randomUUID()}`;
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fh = await open(tmp, "wx", 0o600);
    await fh.writeFile(JSON.stringify(data, null, 2));
    await fh.sync();
    await fh.close();
    fh = undefined;
    await rename(tmp, filePath);
  } catch (err) {
    try {
      await fh?.close();
    } catch {}
    try {
      await rm(tmp, { force: true });
    } catch {}
    throw err;
  }
}

export class BusinessStore {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private state: BusinessState = initialBusinessState();
  private loaded = false;
  private pendingPreviews = new Map<string, CsvImportPreview>();

  constructor(options: { filePath?: string; clock?: () => Date } = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
  }

  async load(): Promise<BusinessState> {
    if (this.loaded) return structuredClone(this.state);
    if (this.filePath) {
      try {
        const raw = await readFile(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<BusinessState>;
        const base = initialBusinessState();
        const savedCard = parsed.businessCard && typeof parsed.businessCard === "object" ? parsed.businessCard : undefined;
        const businessCard: BusinessCard = {
          ...base.businessCard,
          ...(savedCard ?? {}),
          stage: savedCard && VALID_STAGES.has(savedCard.stage) ? savedCard.stage : base.businessCard.stage,
        };
        const goals = Array.isArray(parsed.goals) ? parsed.goals : [];
        const audience = Array.isArray(parsed.audience) ? parsed.audience : [];
        const savedChecklistById = new Map<string, SetupChecklistItem>();
        if (Array.isArray(parsed.setupChecklist)) {
          for (const item of parsed.setupChecklist) {
            if (item && typeof item === "object" && typeof item.id === "string") {
              savedChecklistById.set(item.id, item);
            }
          }
        }
        const setupChecklist = base.setupChecklist.map((def) => {
          const saved = savedChecklistById.get(def.id);
          if (saved) {
            return {
              id: def.id,
              label: typeof saved.label === "string" && saved.label.trim() ? saved.label : def.label,
              done: Boolean(saved.done),
              updatedAt: typeof saved.updatedAt === "string" ? saved.updatedAt : null,
            };
          }
          const autoDone =
            (def.id === "business_card" && Boolean(businessCard.brandName.trim())) ||
            (def.id === "first_goal" && goals.length > 0) ||
            (def.id === "first_audience" && audience.length > 0);
          return { ...def, done: autoDone };
        });

        this.state = {
          version: 1,
          figures: { ...base.figures, ...(parsed.figures ?? {}) },
          finances: Array.isArray(parsed.finances) ? parsed.finances : [],
          targets: Array.isArray(parsed.targets) ? parsed.targets : [],
          importHistory: Array.isArray(parsed.importHistory) ? parsed.importHistory : [],
          businessCard,
          goals,
          audience,
          setupChecklist,
        };
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      }
    }
    this.loaded = true;
    return structuredClone(this.state);
  }

  private async save(): Promise<void> {
    if (!this.filePath) return;
    await atomicWriteJson(this.filePath, this.state);
  }

  private computeSetupReadinessPercent(): number {
    const items = this.state.setupChecklist;
    if (items.length === 0) return 0;
    const done = items.filter((item) => item.done).length;
    return Math.round((done / items.length) * 100);
  }

  private markSetupItem(id: SetupChecklistItemId, done: boolean): void {
    const item = this.state.setupChecklist.find((entry) => entry.id === id);
    if (!item) return;
    if (item.done !== done || item.updatedAt === null) {
      item.done = done;
      item.updatedAt = this.clock().toISOString();
    }
  }

  /**
   * A-117 & A-284: Every figure names its exact source; missing figures
   * are explicitly marked `state: "not_connected"` with `value: null`.
   */
  async getPage(): Promise<{
    overview: SourcedFigure[];
    finances: { figures: SourcedFigure[]; entries: FinanceEntry[]; targets: FinanceTarget[]; bankAccess: false };
    progress: SourcedFigure[];
    reach: SourcedFigure[];
    importHistory: BusinessState["importHistory"];
    businessCard: BusinessCard;
    goals: BusinessGoal[];
    audience: AudienceSegment[];
    setupChecklist: SetupChecklistItem[];
    setupReadinessPercent: number;
  }> {
    await this.load();
    const all = Object.values(this.state.figures).map((f) => structuredClone(f));
    return {
      overview: all.filter((f) => f.domain === "overview" || f.key === "monthly_revenue" || f.key === "audience_reach"),
      finances: {
        figures: all.filter((f) => f.domain === "finances"),
        entries: structuredClone(this.state.finances),
        targets: structuredClone(this.state.targets),
        bankAccess: false,
      },
      progress: all.filter((f) => f.domain === "progress"),
      reach: all.filter((f) => f.domain === "reach"),
      importHistory: structuredClone(this.state.importHistory),
      businessCard: structuredClone(this.state.businessCard),
      goals: structuredClone(this.state.goals),
      audience: structuredClone(this.state.audience),
      setupChecklist: structuredClone(this.state.setupChecklist),
      setupReadinessPercent: this.computeSetupReadinessPercent(),
    };
  }

  async updateBusinessCard(patch: Partial<Omit<BusinessCard, "updatedAt">>): Promise<BusinessCard> {
    await this.load();
    if (patch.stage !== undefined && !VALID_STAGES.has(patch.stage)) {
      throw new Error("invalid_business_stage");
    }
    const cur = this.state.businessCard;
    const next: BusinessCard = {
      brandName: patch.brandName !== undefined ? patch.brandName.trim() : cur.brandName,
      tagline: patch.tagline !== undefined ? patch.tagline.trim() : cur.tagline,
      offer: patch.offer !== undefined ? patch.offer.trim() : cur.offer,
      positioning: patch.positioning !== undefined ? patch.positioning.trim() : cur.positioning,
      website: patch.website !== undefined ? patch.website.trim() : cur.website,
      contact: patch.contact !== undefined ? patch.contact.trim() : cur.contact,
      stage: patch.stage ?? cur.stage,
      updatedAt: this.clock().toISOString(),
    };
    this.state.businessCard = next;
    if (next.brandName.length > 0) {
      this.markSetupItem("business_card", true);
    }
    await this.save();
    return structuredClone(next);
  }

  async createGoal(input: {
    title: string;
    horizon?: GoalHorizon;
    progress?: number;
    status?: GoalStatus;
    milestones?: Array<string | { id?: string; title: string; done?: boolean }>;
  }): Promise<BusinessGoal> {
    await this.load();
    const title = input.title.trim();
    if (!title) throw new Error("goal_title_required");
    const horizon = input.horizon ?? "monthly";
    if (!VALID_HORIZONS.has(horizon)) throw new Error("invalid_goal_horizon");
    const status = input.status ?? "active";
    if (!VALID_GOAL_STATUSES.has(status)) throw new Error("invalid_goal_status");

    const milestones = normalizeMilestones(input.milestones);
    let progress: number;
    if (input.progress !== undefined) {
      if (!Number.isFinite(input.progress) || input.progress < 0 || input.progress > 100) {
        throw new Error("invalid_goal_progress");
      }
      progress = Math.round(input.progress);
    } else if (milestones.length > 0) {
      const doneCount = milestones.filter((m) => m.done).length;
      progress = Math.round((doneCount / milestones.length) * 100);
    } else {
      progress = status === "done" ? 100 : 0;
    }

    const goal: BusinessGoal = {
      id: randomUUID(),
      title,
      horizon,
      progress,
      status,
      milestones,
      updatedAt: this.clock().toISOString(),
    };
    this.state.goals.unshift(goal);
    this.markSetupItem("first_goal", true);
    await this.save();
    return structuredClone(goal);
  }

  async updateGoal(
    id: string,
    patch: {
      title?: string;
      horizon?: GoalHorizon;
      progress?: number;
      status?: GoalStatus;
      milestones?: Array<string | { id?: string; title: string; done?: boolean }>;
    },
  ): Promise<BusinessGoal | null> {
    await this.load();
    const goal = this.state.goals.find((g) => g.id === id);
    if (!goal) return null;
    if (patch.title !== undefined) {
      const trimmed = patch.title.trim();
      if (!trimmed) throw new Error("goal_title_required");
      goal.title = trimmed;
    }
    if (patch.horizon !== undefined) {
      if (!VALID_HORIZONS.has(patch.horizon)) throw new Error("invalid_goal_horizon");
      goal.horizon = patch.horizon;
    }
    if (patch.status !== undefined) {
      if (!VALID_GOAL_STATUSES.has(patch.status)) throw new Error("invalid_goal_status");
      goal.status = patch.status;
    }
    if (patch.milestones !== undefined) {
      goal.milestones = normalizeMilestones(patch.milestones);
    }
    if (patch.progress !== undefined) {
      if (!Number.isFinite(patch.progress) || patch.progress < 0 || patch.progress > 100) {
        throw new Error("invalid_goal_progress");
      }
      goal.progress = Math.round(patch.progress);
    } else if (patch.milestones !== undefined && goal.milestones.length > 0) {
      const doneCount = goal.milestones.filter((m) => m.done).length;
      goal.progress = Math.round((doneCount / goal.milestones.length) * 100);
    }
    goal.updatedAt = this.clock().toISOString();
    await this.save();
    return structuredClone(goal);
  }

  async toggleMilestone(goalId: string, milestoneId: string, done?: boolean): Promise<BusinessGoal | null> {
    await this.load();
    const goal = this.state.goals.find((g) => g.id === goalId);
    if (!goal) return null;
    const milestone = goal.milestones.find((m) => m.id === milestoneId);
    if (!milestone) return null;
    milestone.done = done === undefined ? !milestone.done : Boolean(done);
    const doneCount = goal.milestones.filter((m) => m.done).length;
    goal.progress = goal.milestones.length > 0 ? Math.round((doneCount / goal.milestones.length) * 100) : goal.progress;
    if (goal.milestones.length > 0 && doneCount === goal.milestones.length) {
      goal.status = "done";
    } else if (goal.status === "done" && doneCount < goal.milestones.length) {
      goal.status = "active";
    }
    goal.updatedAt = this.clock().toISOString();
    await this.save();
    return structuredClone(goal);
  }

  async deleteGoal(id: string): Promise<boolean> {
    await this.load();
    const before = this.state.goals.length;
    this.state.goals = this.state.goals.filter((g) => g.id !== id);
    if (this.state.goals.length === before) return false;
    await this.save();
    return true;
  }

  async createAudienceSegment(input: {
    name: string;
    painPoints?: string[];
    channels?: string[];
    estimatedReach?: number;
    notes?: string;
  }): Promise<AudienceSegment> {
    await this.load();
    const name = input.name.trim();
    if (!name) throw new Error("audience_name_required");
    const estimatedReach = input.estimatedReach ?? 0;
    if (!Number.isFinite(estimatedReach) || estimatedReach < 0) {
      throw new Error("invalid_estimated_reach");
    }
    const segment: AudienceSegment = {
      id: randomUUID(),
      name,
      painPoints: normalizeStringList(input.painPoints),
      channels: normalizeStringList(input.channels),
      estimatedReach: Math.round(estimatedReach),
      notes: input.notes?.trim() ?? "",
      updatedAt: this.clock().toISOString(),
    };
    this.state.audience.unshift(segment);
    this.markSetupItem("first_audience", true);
    await this.save();
    return structuredClone(segment);
  }

  async updateAudienceSegment(
    id: string,
    patch: {
      name?: string;
      painPoints?: string[];
      channels?: string[];
      estimatedReach?: number;
      notes?: string;
    },
  ): Promise<AudienceSegment | null> {
    await this.load();
    const segment = this.state.audience.find((s) => s.id === id);
    if (!segment) return null;
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) throw new Error("audience_name_required");
      segment.name = trimmed;
    }
    if (patch.painPoints !== undefined) {
      segment.painPoints = normalizeStringList(patch.painPoints);
    }
    if (patch.channels !== undefined) {
      segment.channels = normalizeStringList(patch.channels);
    }
    if (patch.estimatedReach !== undefined) {
      if (!Number.isFinite(patch.estimatedReach) || patch.estimatedReach < 0) {
        throw new Error("invalid_estimated_reach");
      }
      segment.estimatedReach = Math.round(patch.estimatedReach);
    }
    if (patch.notes !== undefined) {
      segment.notes = patch.notes.trim();
    }
    segment.updatedAt = this.clock().toISOString();
    await this.save();
    return structuredClone(segment);
  }

  async deleteAudienceSegment(id: string): Promise<boolean> {
    await this.load();
    const before = this.state.audience.length;
    this.state.audience = this.state.audience.filter((s) => s.id !== id);
    if (this.state.audience.length === before) return false;
    await this.save();
    return true;
  }

  async toggleSetupItem(
    id: SetupChecklistItemId | string,
    done?: boolean,
  ): Promise<{ item: SetupChecklistItem; setupReadinessPercent: number } | null> {
    await this.load();
    const item = this.state.setupChecklist.find((entry) => entry.id === id);
    if (!item) return null;
    item.done = done === undefined ? !item.done : Boolean(done);
    item.updatedAt = this.clock().toISOString();
    await this.save();
    return {
      item: structuredClone(item),
      setupReadinessPercent: this.computeSetupReadinessPercent(),
    };
  }

  async recordFigure(input: {
    key: string;
    label?: string;
    domain?: BusinessMetricDomain;
    value: number;
    unit?: string;
    source: string;
  }): Promise<SourcedFigure> {
    await this.load();
    const source = input.source.trim();
    if (!source) throw new Error("source_required");
    if (!Number.isFinite(input.value)) throw new Error("invalid_value");
    const existing = this.state.figures[input.key];
    const next: SourcedFigure = {
      key: input.key,
      label: input.label?.trim() || existing?.label || input.key,
      domain: input.domain ?? existing?.domain ?? "overview",
      state: "connected",
      value: input.value,
      unit: input.unit ?? existing?.unit ?? "count",
      source,
      updatedAt: this.clock().toISOString(),
    };
    this.state.figures[input.key] = next;
    await this.save();
    return structuredClone(next);
  }

  async addManualFinanceEntry(input: {
    date: string;
    label: string;
    amount: number;
    currency?: string;
    category?: string;
  }): Promise<FinanceEntry> {
    await this.load();
    if (!input.label.trim() || !Number.isFinite(input.amount)) throw new Error("invalid_finance_entry");
    const entry: FinanceEntry = {
      id: randomUUID(),
      date: input.date.trim() || this.clock().toISOString().slice(0, 10),
      label: input.label.trim(),
      amount: input.amount,
      currency: input.currency?.trim() || "PLN",
      category: input.category?.trim() || "general",
      source: "manual",
    };
    this.state.finances.unshift(entry);
    await this.recomputeFinanceFigures("manual");
    await this.save();
    return structuredClone(entry);
  }

  /** A-244: CSV import preview -> commit -> undo (no bank access). */
  previewCsvImport(csvText: string, filename = "import.csv"): CsvImportPreview {
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const entries: Omit<FinanceEntry, "id" | "batchId">[] = [];
    let skippedRows = 0;
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i]!.split(",").map((p) => p.trim());
      if (i === 0 && parts[0]?.toLowerCase() === "date") continue;
      const [date, label, rawAmount, currency = "PLN", category = "imported"] = parts;
      const amount = Number(rawAmount);
      if (!date || !label || !Number.isFinite(amount)) {
        skippedRows++;
        continue;
      }
      entries.push({ date, label, amount, currency, category, source: `csv:${filename}` });
    }
    const preview: CsvImportPreview = { previewId: randomUUID(), filename, entries, skippedRows };
    this.pendingPreviews.set(preview.previewId, preview);
    return structuredClone(preview);
  }

  async commitCsvImport(previewId: string): Promise<{ batchId: string; importedCount: number } | null> {
    await this.load();
    const preview = this.pendingPreviews.get(previewId);
    if (!preview) return null;
    this.pendingPreviews.delete(previewId);
    const batchId = randomUUID();
    for (const item of preview.entries) {
      this.state.finances.unshift({ id: randomUUID(), batchId, ...item });
    }
    this.state.importHistory.unshift({
      batchId,
      filename: preview.filename,
      count: preview.entries.length,
      importedAt: this.clock().toISOString(),
    });
    await this.recomputeFinanceFigures(`csv:${preview.filename}`);
    await this.save();
    return { batchId, importedCount: preview.entries.length };
  }

  async undoLastImport(): Promise<{ undoneBatchId: string; removedCount: number } | null> {
    await this.load();
    const last = this.state.importHistory.shift();
    if (!last) return null;
    const before = this.state.finances.length;
    this.state.finances = this.state.finances.filter((e) => e.batchId !== last.batchId);
    const removedCount = before - this.state.finances.length;
    await this.recomputeFinanceFigures("manual");
    await this.save();
    return { undoneBatchId: last.batchId, removedCount };
  }

  private async recomputeFinanceFigures(source: string): Promise<void> {
    if (this.state.finances.length === 0) {
      for (const k of ["monthly_revenue", "monthly_expenses"] as const) {
        const cur = this.state.figures[k]!;
        this.state.figures[k] = { ...cur, state: "not_connected", value: null, source: null, updatedAt: null };
      }
      return;
    }
    const rev = this.state.finances.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0);
    const exp = this.state.finances.filter((e) => e.amount < 0).reduce((s, e) => s + Math.abs(e.amount), 0);
    const now = this.clock().toISOString();
    this.state.figures.monthly_revenue = {
      ...this.state.figures.monthly_revenue!,
      state: "connected",
      value: rev,
      source,
      updatedAt: now,
    };
    this.state.figures.monthly_expenses = {
      ...this.state.figures.monthly_expenses!,
      state: "connected",
      value: exp,
      source,
      updatedAt: now,
    };
  }
}

// ── 2. Skills Manager (A-224, A-272, A-278) ────────────────────────────────

export interface SkillCard {
  id: string;
  name: string;
  category: string;
  summary: string;
  tags: string[];
  path: string;
}

export interface SkillAuditResult {
  safe: boolean;
  risk: "low" | "medium" | "high";
  findings: string[];
}

export function auditSkillContent(content: string): SkillAuditResult {
  const findings: string[] = [];
  if (/\bcurl\b.*\|\s*(?:ba)?sh\b/i.test(content) || /\bwget\b.*\|\s*(?:ba)?sh\b/i.test(content)) {
    findings.push("Piped remote shell execution detected (curl/wget | sh).");
  }
  if (/\brm\s+-rf\s+\/(?:\s|$)/i.test(content)) {
    findings.push("Destructive root filesystem deletion pattern detected.");
  }
  if (/\/etc\/shadow|~\/\.ssh\/id_/i.test(content)) {
    findings.push("References sensitive host credential paths.");
  }
  const risk = findings.length > 0 ? "high" : content.length > 4000 ? "medium" : "low";
  return { safe: findings.length === 0, risk, findings };
}

export class SkillsManager {
  private readonly skillsDir: string;

  constructor(options: { skillsDir: string }) {
    this.skillsDir = resolve(options.skillsDir);
  }

  private async isContainedNonSymlink(absPath: string): Promise<boolean> {
    const lst = await lstat(absPath).catch(() => null);
    if (!lst || lst.isSymbolicLink()) return false;
    const realRoot = await realpath(this.skillsDir).catch(() => null);
    const realTarget = await realpath(absPath).catch(() => null);
    if (!realRoot || !realTarget) return false;
    return realTarget === realRoot || realTarget.startsWith(realRoot + sep);
  }

  /** A-224: Scans disk live so any skill added on disk appears immediately. Never follows symlinks. */
  async scan(): Promise<{
    cards: SkillCard[];
    tree: Record<string, SkillCard[]>;
    constellation: { nodes: Array<{ id: string; label: string; category: string }>; edges: Array<{ from: string; to: string; tag: string }> };
  }> {
    const cards: SkillCard[] = [];
    const realRoot = await realpath(this.skillsDir).catch(() => null);
    if (!realRoot) return { cards: [], tree: {}, constellation: { nodes: [], edges: [] } };

    const walk = async (dir: string) => {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
        throw err;
      }
      for (const name of names.sort()) {
        const full = join(dir, name);
        const st = await lstat(full).catch(() => null);
        if (!st || st.isSymbolicLink()) continue;
        const realFull = await realpath(full).catch(() => null);
        if (!realFull || (realFull !== realRoot && !realFull.startsWith(realRoot + sep))) continue;
        if (st.isDirectory()) {
          await walk(full);
        } else if (st.isFile() && name.endsWith(".md")) {
          const rel = relative(this.skillsDir, full).split(sep).join("/");
          const raw = await readFile(full, "utf8");
          const heading = raw.match(/^#\s+(.+)$/m)?.[1]?.trim();
          const firstLine = raw
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l && !l.startsWith("#") && !l.startsWith("---"));
          const tags = [...new Set((raw.match(/#[a-z0-9_-]{2,24}/gi) ?? []).map((t) => t.slice(1).toLowerCase()))];
          const segs = rel.split("/");
          const category = segs.length > 1 ? segs[0]! : "general";
          const id = rel.replace(/\/SKILL\.md$/i, "").replace(/\.md$/i, "").replace(/[^a-z0-9._-]+/gi, "-");
          cards.push({
            id,
            name: heading || basename(rel, ".md"),
            category,
            summary: (firstLine ?? "").slice(0, 180),
            tags,
            path: rel,
          });
        }
      }
    };
    await walk(this.skillsDir);

    const tree: Record<string, SkillCard[]> = {};
    for (const c of cards) {
      tree[c.category] = [...(tree[c.category] ?? []), c];
    }

    const nodes = cards.map((c) => ({ id: c.id, label: c.name, category: c.category }));
    const edges: Array<{ from: string; to: string; tag: string }> = [];
    for (let i = 0; i < cards.length; i++) {
      for (let j = i + 1; j < cards.length; j++) {
        const shared = cards[i]!.tags.find((tag) => cards[j]!.tags.includes(tag));
        if (shared) edges.push({ from: cards[i]!.id, to: cards[j]!.id, tag: shared });
      }
    }
    return { cards, tree, constellation: { nodes, edges } };
  }

  async readSkill(id: string): Promise<{ card: SkillCard; content: string; audit: SkillAuditResult } | null> {
    const { cards } = await this.scan();
    const card = cards.find((c) => c.id === id);
    if (!card) return null;
    const full = resolve(this.skillsDir, card.path);
    if (!(await this.isContainedNonSymlink(full))) return null;
    const content = await readFile(full, "utf8");
    return { card, content, audit: auditSkillContent(content) };
  }

  async installSkill(input: {
    category: string;
    slug: string;
    content: string;
    approved: boolean;
  }): Promise<{ ok: true; path: string; audit: SkillAuditResult } | { ok: false; code: string; audit?: SkillAuditResult }> {
    if (!input.approved) return { ok: false, code: "approval_required" };
    const audit = auditSkillContent(input.content);
    if (!audit.safe) return { ok: false, code: "audit_failed", audit };
    const safeCat = input.category.replace(/[^a-z0-9_-]/gi, "");
    const safeSlug = input.slug.replace(/[^a-z0-9_-]/gi, "");
    if (!safeCat || !safeSlug) return { ok: false, code: "invalid_skill_path" };

    // Verify skillsDir and every parent segment is non-symlink and canonically contained
    const rootStat = await lstat(this.skillsDir).catch((e: unknown) =>
      (e as NodeJS.ErrnoException)?.code === "ENOENT" ? null : Promise.reject(e),
    );
    if (rootStat) {
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { ok: false, code: "symlink_parent_refused" };
    } else {
      await mkdir(this.skillsDir, { recursive: true });
    }
    const realRoot = await realpath(this.skillsDir);

    let cur = this.skillsDir;
    for (const seg of [safeCat, safeSlug]) {
      cur = join(cur, seg);
      const st = await lstat(cur).catch((e: unknown) =>
        (e as NodeJS.ErrnoException)?.code === "ENOENT" ? null : Promise.reject(e),
      );
      if (st) {
        if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, code: "symlink_parent_refused" };
      } else {
        await mkdir(cur);
      }
      const realCur = await realpath(cur);
      if (realCur !== realRoot && !realCur.startsWith(realRoot + sep)) {
        return { ok: false, code: "symlink_parent_refused" };
      }
    }

    const target = join(cur, "SKILL.md");
    const targetStat = await lstat(target).catch((e: unknown) =>
      (e as NodeJS.ErrnoException)?.code === "ENOENT" ? null : Promise.reject(e),
    );
    if (targetStat) {
      return { ok: false, code: targetStat.isSymbolicLink() ? "target_is_symlink" : "skill_already_exists" };
    }

    const fh = await open(target, "wx", 0o600);
    try {
      await fh.writeFile(input.content, "utf8");
      await fh.sync();
    } finally {
      await fh.close();
    }
    return { ok: true, path: relative(this.skillsDir, target).split(sep).join("/"), audit };
  }

  async removeSkill(id: string, approved: boolean): Promise<{ ok: true } | { ok: false; code: string }> {
    if (!approved) return { ok: false, code: "approval_required" };
    const { cards } = await this.scan();
    const card = cards.find((c) => c.id === id);
    if (!card) return { ok: false, code: "not_found" };
    const full = resolve(this.skillsDir, card.path);
    if (!(await this.isContainedNonSymlink(full))) return { ok: false, code: "symlink_parent_refused" };
    await rm(full, { force: true });
    return { ok: true };
  }
}

// ── 3. Omarchy Desktop Bridge (A-116) ──────────────────────────────────────

export interface OmarchyStatus {
  installed: boolean;
  files: string[];
  theme: { connected: boolean; palette: Record<string, string>; reason?: string };
}

const OMARCHY_OWNED_FILES: readonly string[] = [
  "applications/caesar.desktop",
  "omarchy/bar-widgets/caesar.json",
];
const OMARCHY_OWNED_SET = new Set<string>(OMARCHY_OWNED_FILES);
const SHA256_HEX = /^[a-f0-9]{64}$/;

function sha256Text(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function validateExecPath(execPath: string): string {
  const trimmed = execPath.trim();
  if (!trimmed || trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error("invalid_exec_path");
  }
  return trimmed;
}

/**
 * A-116: Linux desktop integration (bar widget, launcher entry, theme following).
 * - Refuses to overwrite pre-existing or user-edited files unless proven owned by hash.
 * - Verifies every parent directory segment is non-symlink and resolved under configRoot.
 * - remove() deletes ONLY unchanged owned files matching recorded hashes; otherwise preserves and reports skippedFiles.
 */
export class OmarchyBridge {
  private readonly configRoot: string;
  private readonly manifestPath: string;

  constructor(options: { configRoot: string }) {
    this.configRoot = resolve(options.configRoot);
    this.manifestPath = join(this.configRoot, "caesar-omarchy-manifest.json");
  }

  private async verifyParentChain(rel: string, createMissing: boolean): Promise<string | null> {
    if (!OMARCHY_OWNED_SET.has(rel)) return null;
    const rootStat = await lstat(this.configRoot).catch((e: unknown) =>
      (e as NodeJS.ErrnoException)?.code === "ENOENT" ? null : Promise.reject(e),
    );
    if (rootStat) {
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("symlink_parent_refused");
    } else if (createMissing) {
      await mkdir(this.configRoot, { recursive: true });
    } else {
      return null;
    }

    const realRoot = await realpath(this.configRoot);
    const parentSegments = dirname(rel).split("/").filter((s) => s && s !== ".");
    let cur = this.configRoot;
    for (const seg of parentSegments) {
      cur = join(cur, seg);
      const st = await lstat(cur).catch((e: unknown) =>
        (e as NodeJS.ErrnoException)?.code === "ENOENT" ? null : Promise.reject(e),
      );
      if (st) {
        if (st.isSymbolicLink() || !st.isDirectory()) throw new Error("symlink_parent_refused");
      } else if (createMissing) {
        await mkdir(cur);
      } else {
        return null;
      }
      const realCur = await realpath(cur);
      if (realCur !== realRoot && !realCur.startsWith(realRoot + sep)) {
        throw new Error("symlink_parent_refused");
      }
    }
    return cur;
  }

  private async inspectManifest(): Promise<
    | { state: "missing" }
    | { state: "valid"; hashes: Record<string, string> }
    | { state: "invalid" }
  > {
    const mStat = await lstat(this.manifestPath).catch((e: unknown) =>
      (e as NodeJS.ErrnoException)?.code === "ENOENT" ? null : Promise.reject(e),
    );
    if (!mStat) return { state: "missing" };
    if (mStat.isSymbolicLink() || !mStat.isFile()) return { state: "invalid" };
    try {
      const parsed = JSON.parse(await readFile(this.manifestPath, "utf8")) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { state: "invalid" };
      if (parsed.version !== 1 || parsed.owner !== "caesar-omarchy-bridge") return { state: "invalid" };
      if (
        !Array.isArray(parsed.files) ||
        parsed.files.length !== OMARCHY_OWNED_FILES.length ||
        parsed.files.some((f) => typeof f !== "string" || !OMARCHY_OWNED_SET.has(f))
      ) {
        return { state: "invalid" };
      }
      if (!parsed.hashes || typeof parsed.hashes !== "object" || Array.isArray(parsed.hashes)) return { state: "invalid" };
      const hashesObj = parsed.hashes as Record<string, unknown>;
      const keys = Object.keys(hashesObj);
      if (keys.length !== OMARCHY_OWNED_FILES.length) return { state: "invalid" };
      const hashes: Record<string, string> = {};
      for (const rel of OMARCHY_OWNED_FILES) {
        const val = hashesObj[rel];
        if (typeof val !== "string" || !SHA256_HEX.test(val)) return { state: "invalid" };
        hashes[rel] = val;
      }
      return { state: "valid", hashes };
    } catch {
      return { state: "invalid" };
    }
  }

  private async resolveOwnedTarget(rel: string): Promise<string | null> {
    if (!OMARCHY_OWNED_SET.has(rel)) return null;
    try {
      const parent = await this.verifyParentChain(rel, false);
      if (!parent) return null;
    } catch {
      return null;
    }
    const full = resolve(this.configRoot, rel);
    if (!full.startsWith(this.configRoot + sep)) return null;
    const lst = await lstat(full).catch(() => null);
    if (!lst || lst.isSymbolicLink() || !lst.isFile()) return null;
    return full;
  }

  async readThemePalette(): Promise<OmarchyStatus["theme"]> {
    const themePath = join(this.configRoot, "omarchy", "current", "theme", "colors.toml");
    try {
      const raw = await readFile(themePath, "utf8");
      const palette: Record<string, string> = {};
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*([a-z0-9_]+)\s*=\s*["']([^"']+)["']/i);
        if (m) palette[m[1]!] = m[2]!;
      }
      return { connected: Object.keys(palette).length > 0, palette };
    } catch {
      return { connected: false, palette: {}, reason: "theme_not_found" };
    }
  }

  async status(): Promise<OmarchyStatus> {
    const manifest = await this.inspectManifest();
    const hashes = manifest.state === "valid" ? manifest.hashes : {};
    const existing: string[] = [];
    for (const rel of OMARCHY_OWNED_FILES) {
      const full = await this.resolveOwnedTarget(rel);
      if (!full) continue;
      if (hashes[rel]) {
        const content = await readFile(full, "utf8").catch(() => null);
        if (content !== null && sha256Text(content) === hashes[rel]) {
          existing.push(rel);
        }
      }
    }
    return {
      installed: existing.length > 0,
      files: existing,
      theme: await this.readThemePalette(),
    };
  }

  async install(execPath = "caesar"): Promise<OmarchyStatus> {
    const safeExec = validateExecPath(execPath);
    const desktopRel = OMARCHY_OWNED_FILES[0]!;
    const widgetRel = OMARCHY_OWNED_FILES[1]!;
    const planned: Array<{ rel: string; content: string }> = [
      {
        rel: desktopRel,
        content: `[Desktop Entry]\nType=Application\nName=Caesar\nExec=${safeExec}\nCategories=Utility;\n`,
      },
      {
        rel: widgetRel,
        content: JSON.stringify({ id: "caesar.bar", label: "Caesar", endpoint: "http://127.0.0.1/api/setup/doctor" }, null, 2),
      },
    ];

    const manifest = await this.inspectManifest();
    if (manifest.state === "invalid") {
      throw new Error("invalid_manifest_refused");
    }
    const ownedHashes = manifest.state === "valid" ? manifest.hashes : {};

    // Pre-validate every parent directory chain and target file BEFORE writing anything
    for (const item of planned) {
      await this.verifyParentChain(item.rel, false);
      const full = resolve(this.configRoot, item.rel);
      const st = await lstat(full).catch((e: unknown) =>
        (e as NodeJS.ErrnoException)?.code === "ENOENT" ? null : Promise.reject(e),
      );
      if (st) {
        if (st.isSymbolicLink() || !st.isFile()) throw new Error("target_is_symlink");
        const expectedHash = ownedHashes[item.rel];
        const actualHash = sha256Text(await readFile(full, "utf8"));
        if (!expectedHash || actualHash !== expectedHash) {
          throw new Error("existing_user_file");
        }
      }
    }

    const nextHashes: Record<string, string> = {};
    for (const item of planned) {
      await this.verifyParentChain(item.rel, true);
      const full = resolve(this.configRoot, item.rel);
      await writeFile(full, item.content, "utf8");
      nextHashes[item.rel] = sha256Text(item.content);
    }

    await atomicWriteJson(this.manifestPath, {
      version: 1,
      owner: "caesar-omarchy-bridge",
      files: [...OMARCHY_OWNED_FILES],
      hashes: nextHashes,
    });
    return this.status();
  }

  async remove(): Promise<{ ok: true; removedFiles: string[]; skippedFiles: Array<{ path: string; reason: string }> }> {
    const manifest = await this.inspectManifest();
    const removedFiles: string[] = [];
    const skippedFiles: Array<{ path: string; reason: string }> = [];

    if (manifest.state === "invalid") {
      skippedFiles.push({ path: "caesar-omarchy-manifest.json", reason: "invalid_manifest" });
      return { ok: true, removedFiles, skippedFiles };
    }

    const ownedHashes = manifest.state === "valid" ? manifest.hashes : {};

    for (const rel of OMARCHY_OWNED_FILES) {
      const full = await this.resolveOwnedTarget(rel);
      if (!full) {
        const rawPath = resolve(this.configRoot, rel);
        const rawStat = await lstat(rawPath).catch(() => null);
        if (rawStat) skippedFiles.push({ path: rel, reason: "symlink_or_unsafe_path" });
        continue;
      }
      const expectedHash = ownedHashes[rel];
      if (!expectedHash) {
        skippedFiles.push({ path: rel, reason: "unowned" });
        continue;
      }
      const actualHash = sha256Text(await readFile(full, "utf8"));
      if (actualHash !== expectedHash) {
        skippedFiles.push({ path: rel, reason: "hash_mismatch" });
        continue;
      }
      await rm(full, { force: true });
      removedFiles.push(rel);
    }

    if (manifest.state === "valid" && skippedFiles.length === 0) {
      await rm(this.manifestPath, { force: true });
    }
    return { ok: true, removedFiles, skippedFiles };
  }
}

// ── core/modules sandbox entrypoints ───────────────────────────────────────

export function smoke(): boolean {
  const store = new BusinessStore();
  const preview = store.previewCsvImport("date,label,amount\n2026-12-07,Test,100", "smoke.csv");
  const audit = auditSkillContent("# Safe skill\nHello");
  return preview.entries.length === 1 && audit.safe;
}

export async function handle(action: string, payload: unknown): Promise<unknown> {
  if (action === "ping") return { module: "caesar-business", ok: true };
  if (action === "audit_skill" && payload && typeof payload === "object" && typeof (payload as { content?: unknown }).content === "string") {
    return auditSkillContent((payload as { content: string }).content);
  }
  if (action === "overview") {
    return new BusinessStore().getPage();
  }
  return { module: "caesar-business", action };
}
