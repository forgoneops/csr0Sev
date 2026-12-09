import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export type JobLastStatus = "idle" | "ok" | "failed" | "skipped_disabled";
export type JobRunStatus = "ok" | "failed" | "skipped_disabled";

export interface ScheduledJob {
  id: string;
  name: string;
  schedule: string;
  intervalMs: number;
  prompt: string;
  connectorId: string | null;
  enabled: boolean;
  budgetTokens: number;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  lastStatus: JobLastStatus;
  lastSummary: string | null;
}

export interface JobRunRecord {
  id: string;
  jobId: string;
  connectorId: string | null;
  status: JobRunStatus;
  summary: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

export interface SchedulerConnectorRegistry {
  isEnabled(id: string): boolean;
  getPrimaryConnectorId(): string | null;
}

export type JobRunner = (
  job: ScheduledJob,
  connectorId: string,
) => Promise<{ ok: boolean; summary: string }> | { ok: boolean; summary: string };

export interface AutomationSchedulerOptions {
  filePath?: string;
  connectors: SchedulerConnectorRegistry;
  runner?: JobRunner;
  clock?: () => Date;
  maxRunsHistory?: number;
}

export interface CreateJobInput {
  id?: string;
  name: string;
  schedule: string;
  intervalMs: number;
  prompt: string;
  connectorId?: string | null;
  enabled?: boolean;
  budgetTokens?: number;
}

export interface UpdateJobPatch {
  name?: string;
  schedule?: string;
  intervalMs?: number;
  prompt?: string;
  connectorId?: string | null;
  enabled?: boolean;
  budgetTokens?: number;
}

export class SchedulerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SchedulerError";
    this.code = code;
  }
}

interface PersistedSchedulerState {
  version: 1;
  jobs: ScheduledJob[];
  runs: JobRunRecord[];
}

function cloneJob(job: ScheduledJob): ScheduledJob {
  return { ...job };
}

function cloneRun(run: JobRunRecord): JobRunRecord {
  return { ...run };
}

function normalizeConnectorId(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new SchedulerError("invalid_connector_id", "connectorId must be a string or null.");
  }
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export class AutomationScheduler {
  private readonly filePath?: string;
  private readonly connectors: SchedulerConnectorRegistry;
  private readonly runner?: JobRunner;
  private readonly clock: () => Date;
  private readonly maxRunsHistory: number;
  private readonly jobs = new Map<string, ScheduledJob>();
  private runs: JobRunRecord[] = [];
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(options: AutomationSchedulerOptions) {
    this.filePath = options.filePath;
    this.connectors = options.connectors;
    this.runner = options.runner;
    this.clock = options.clock ?? (() => new Date());
    this.maxRunsHistory = Math.max(10, Math.floor(options.maxRunsHistory ?? 200));
  }

  async load(): Promise<void> {
    if (!this.filePath) return;

    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (err: unknown) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        this.jobs.clear();
        this.runs = [];
        return;
      }
      throw err;
    }

    const parsed = JSON.parse(raw) as Partial<PersistedSchedulerState>;
    this.jobs.clear();
    if (Array.isArray(parsed.jobs)) {
      for (const job of parsed.jobs) {
        if (job && typeof job === "object" && typeof job.id === "string" && job.id.trim()) {
          this.jobs.set(job.id, cloneJob(job));
        }
      }
    }
    this.runs = Array.isArray(parsed.runs) ? parsed.runs.map(cloneRun) : [];
  }

  listJobs(): ScheduledJob[] {
    return Array.from(this.jobs.values(), cloneJob);
  }

  getJob(id: string): ScheduledJob | undefined {
    const job = this.jobs.get(id);
    return job ? cloneJob(job) : undefined;
  }

  listRuns(jobId?: string): JobRunRecord[] {
    if (jobId === undefined) {
      return this.runs.map(cloneRun);
    }
    return this.runs.filter((run) => run.jobId === jobId).map(cloneRun);
  }

  async createJob(input: CreateJobInput): Promise<ScheduledJob> {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) {
      throw new SchedulerError("invalid_name", "Job name must be a non-empty string.");
    }

    const schedule = typeof input.schedule === "string" ? input.schedule.trim() : "";
    if (!schedule) {
      throw new SchedulerError("invalid_schedule", "Job schedule must be a non-empty string.");
    }

    if (
      typeof input.intervalMs !== "number" ||
      !Number.isFinite(input.intervalMs) ||
      input.intervalMs <= 0
    ) {
      throw new SchedulerError(
        "invalid_interval",
        "Job intervalMs must be a positive finite number.",
      );
    }

    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) {
      throw new SchedulerError("invalid_prompt", "Job prompt must be a non-empty string.");
    }

    const budgetTokens = input.budgetTokens ?? 4000;
    if (typeof budgetTokens !== "number" || !Number.isFinite(budgetTokens) || budgetTokens < 0) {
      throw new SchedulerError(
        "invalid_budget_tokens",
        "Job budgetTokens must be a non-negative finite number.",
      );
    }

    const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : randomUUID();
    if (this.jobs.has(id)) {
      throw new SchedulerError("job_exists", `Job "${id}" already exists.`);
    }

    const now = this.clock().toISOString();
    const job: ScheduledJob = {
      id,
      name,
      schedule,
      intervalMs: Math.floor(input.intervalMs),
      prompt,
      connectorId: normalizeConnectorId(input.connectorId),
      enabled: input.enabled ?? true,
      budgetTokens: Math.floor(budgetTokens),
      createdAt: now,
      updatedAt: now,
      lastRunAt: null,
      lastStatus: "idle",
      lastSummary: null,
    };

    this.jobs.set(id, job);
    await this.persist();
    return cloneJob(job);
  }

  async updateJob(id: string, patch: UpdateJobPatch): Promise<ScheduledJob> {
    const existing = this.jobs.get(id);
    if (!existing) {
      throw new SchedulerError("job_not_found", `Job "${id}" not found.`);
    }

    const next: ScheduledJob = { ...existing };

    if (patch.name !== undefined) {
      const name = typeof patch.name === "string" ? patch.name.trim() : "";
      if (!name) {
        throw new SchedulerError("invalid_name", "Job name must be a non-empty string.");
      }
      next.name = name;
    }

    if (patch.schedule !== undefined) {
      const schedule = typeof patch.schedule === "string" ? patch.schedule.trim() : "";
      if (!schedule) {
        throw new SchedulerError("invalid_schedule", "Job schedule must be a non-empty string.");
      }
      next.schedule = schedule;
    }

    if (patch.intervalMs !== undefined) {
      if (
        typeof patch.intervalMs !== "number" ||
        !Number.isFinite(patch.intervalMs) ||
        patch.intervalMs <= 0
      ) {
        throw new SchedulerError(
          "invalid_interval",
          "Job intervalMs must be a positive finite number.",
        );
      }
      next.intervalMs = Math.floor(patch.intervalMs);
    }

    if (patch.prompt !== undefined) {
      const prompt = typeof patch.prompt === "string" ? patch.prompt.trim() : "";
      if (!prompt) {
        throw new SchedulerError("invalid_prompt", "Job prompt must be a non-empty string.");
      }
      next.prompt = prompt;
    }

    if (patch.connectorId !== undefined) {
      next.connectorId = normalizeConnectorId(patch.connectorId);
    }

    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") {
        throw new SchedulerError("invalid_enabled", "Job enabled must be a boolean.");
      }
      next.enabled = patch.enabled;
    }

    if (patch.budgetTokens !== undefined) {
      if (
        typeof patch.budgetTokens !== "number" ||
        !Number.isFinite(patch.budgetTokens) ||
        patch.budgetTokens < 0
      ) {
        throw new SchedulerError(
          "invalid_budget_tokens",
          "Job budgetTokens must be a non-negative finite number.",
        );
      }
      next.budgetTokens = Math.floor(patch.budgetTokens);
    }

    next.updatedAt = this.clock().toISOString();
    this.jobs.set(id, next);
    await this.persist();
    return cloneJob(next);
  }

  async deleteJob(id: string): Promise<boolean> {
    const deleted = this.jobs.delete(id);
    if (deleted) {
      await this.persist();
    }
    return deleted;
  }

  async runJobNow(id: string): Promise<JobRunRecord> {
    const job = this.jobs.get(id);
    if (!job) {
      throw new SchedulerError("job_not_found", `Job "${id}" not found.`);
    }

    const startedDate = this.clock();
    const startedAt = startedDate.toISOString();
    const startMs = startedDate.getTime();
    const resolvedConnectorId = job.connectorId ?? this.connectors.getPrimaryConnectorId();

    if (!resolvedConnectorId || !this.connectors.isEnabled(resolvedConnectorId)) {
      const summary = resolvedConnectorId
        ? `Connector "${resolvedConnectorId}" is disabled.`
        : "No enabled connector available.";
      const record: JobRunRecord = {
        id: randomUUID(),
        jobId: job.id,
        connectorId: resolvedConnectorId ?? null,
        status: "skipped_disabled",
        summary,
        startedAt,
        finishedAt: startedAt,
        durationMs: 0,
      };
      this.recordRun(job, record);
      await this.persist();
      return cloneRun(record);
    }

    let status: JobRunStatus;
    let summary: string;

    if (!this.runner) {
      status = "failed";
      summary = "No job runner configured.";
    } else {
      try {
        const result = await this.runner(cloneJob(job), resolvedConnectorId);
        status = result.ok ? "ok" : "failed";
        summary = result.summary;
      } catch (err: unknown) {
        status = "failed";
        summary = err instanceof Error ? err.message : String(err);
      }
    }

    const finishedDate = this.clock();
    const finishedAt = finishedDate.toISOString();
    const durationMs = Math.max(0, finishedDate.getTime() - startMs);

    const record: JobRunRecord = {
      id: randomUUID(),
      jobId: job.id,
      connectorId: resolvedConnectorId,
      status,
      summary,
      startedAt,
      finishedAt,
      durationMs,
    };

    this.recordRun(job, record);
    await this.persist();
    return cloneRun(record);
  }

  async tick(now?: Date | number): Promise<JobRunRecord[]> {
    const nowMs =
      now instanceof Date
        ? now.getTime()
        : typeof now === "number"
          ? now
          : this.clock().getTime();

    const dueIds: string[] = [];
    for (const job of this.jobs.values()) {
      if (!job.enabled) continue;
      if (!job.lastRunAt) {
        dueIds.push(job.id);
        continue;
      }
      const lastRunMs = Date.parse(job.lastRunAt);
      if (Number.isNaN(lastRunMs) || nowMs - lastRunMs >= job.intervalMs) {
        dueIds.push(job.id);
      }
    }

    const records: JobRunRecord[] = [];
    for (const id of dueIds) {
      records.push(await this.runJobNow(id));
    }
    return records;
  }

  private recordRun(job: ScheduledJob, record: JobRunRecord): void {
    job.lastRunAt = record.finishedAt;
    job.lastStatus = record.status;
    job.lastSummary = record.summary;
    job.updatedAt = record.finishedAt;

    this.runs.push(record);
    if (this.runs.length > this.maxRunsHistory) {
      this.runs = this.runs.slice(this.runs.length - this.maxRunsHistory);
    }
  }

  private persist(): Promise<void> {
    if (!this.filePath) return Promise.resolve();

    const targetPath = this.filePath;
    const payload = JSON.stringify(
      {
        version: 1,
        jobs: this.listJobs(),
        runs: this.runs,
      } satisfies PersistedSchedulerState,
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
