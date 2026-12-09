import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export type TaskStatus = "todo" | "in_progress" | "done" | "blocked";
export type RunStatus = "running" | "stopped" | "done" | "failed";
export type OrderStatus = "queued" | "dispatched" | "done" | "cancelled";

export interface BoardTask {
  id: string;
  title: string;
  status: TaskStatus;
  assignee?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRunRecord {
  id: string;
  label: string;
  agentId: string;
  machine: string;
  status: RunStatus;
  startedAt: string;
  endedAt?: string;
  orderId?: string;
  document?: string;
  error?: string;
  /** Only set when completed via the trusted injected BoardOrderRunner callback. */
  provenance?: "executor";
}

export interface BoardRunCompletion {
  status: "done" | "failed";
  document?: string;
  error?: string;
}

export interface BoardOrderRunner {
  execute(
    order: BoardOrder,
    run: AgentRunRecord,
    onComplete: (result: BoardRunCompletion) => Promise<AgentRunRecord | null>,
  ): Promise<{ started: true } | BoardRunCompletion> | { started: true } | BoardRunCompletion;
}

export type DispatchOrderResult =
  | { dispatched: true; order: BoardOrder; run: AgentRunRecord }
  | { dispatched: false; reason: "not_found" | "not_queued" | "executor_not_connected"; order?: BoardOrder };

export interface StickyNote {
  id: string;
  text: string;
  color: string;
  x: number;
  y: number;
  createdAt: string;
}

export interface BoardReminder {
  id: string;
  title: string;
  dueAt: string;
  done: boolean;
}

export interface WhiteboardItem {
  id: string;
  kind: "card" | "box" | "arrow";
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BoardOrder {
  id: string;
  title: string;
  targetAgent: string;
  payload: Record<string, unknown>;
  status: OrderStatus;
  runId?: string;
  createdAt: string;
  dispatchedAt?: string;
}

export interface BoardState {
  version: 1;
  tasks: BoardTask[];
  runs: AgentRunRecord[];
  notes: StickyNote[];
  reminders: BoardReminder[];
  whiteboard: WhiteboardItem[];
  orders: BoardOrder[];
}

const emptyBoard = (): BoardState => ({
  version: 1,
  tasks: [],
  runs: [],
  notes: [],
  reminders: [],
  whiteboard: [],
  orders: [],
});

export interface BoardStoreOptions {
  filePath?: string;
  clock?: () => Date;
  onStopRun?: (run: AgentRunRecord) => void | Promise<void>;
  /** Trusted host-injected executor. Without it, dispatchOrder stays queued/not_connected. */
  runner?: BoardOrderRunner;
  defaultConnectorId?: () => string;
}

/**
 * A-052 & A-288: Board with owner tasks, agent runs (including remote machines
 * with the same Stop), sticky notes, reminders, whiteboard, orders & dispatcher.
 */
export class BoardStore {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private readonly onStopRun?: (run: AgentRunRecord) => void | Promise<void>;
  private readonly runner?: BoardOrderRunner;
  private readonly defaultConnectorId?: () => string;
  private state: BoardState = emptyBoard();
  private loaded = false;

  constructor(options: BoardStoreOptions = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
    this.onStopRun = options.onStopRun;
    this.runner = options.runner;
    this.defaultConnectorId = options.defaultConnectorId;
  }

  hasRunner(): boolean {
    return this.runner !== undefined;
  }

  async load(): Promise<BoardState> {
    if (this.loaded) return structuredClone(this.state);
    if (this.filePath) {
      try {
        const raw = await readFile(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<BoardState>;
        this.state = {
          version: 1,
          tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
          runs: Array.isArray(parsed.runs) ? parsed.runs : [],
          notes: Array.isArray(parsed.notes) ? parsed.notes : [],
          reminders: Array.isArray(parsed.reminders) ? parsed.reminders : [],
          whiteboard: Array.isArray(parsed.whiteboard) ? parsed.whiteboard : [],
          orders: Array.isArray(parsed.orders) ? parsed.orders : [],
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
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${randomUUID()}`;
    let fh: Awaited<ReturnType<typeof open>> | undefined;
    try {
      fh = await open(tmp, "wx", 0o600);
      await fh.writeFile(JSON.stringify(this.state, null, 2));
      await fh.sync();
      await fh.close();
      fh = undefined;
      await rename(tmp, this.filePath);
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

  async getState(): Promise<BoardState> {
    await this.load();
    return structuredClone(this.state);
  }

  async addTask(title: string, assignee?: string): Promise<BoardTask> {
    await this.load();
    const trimmed = title.trim();
    if (!trimmed) throw new Error("empty_title");
    const now = this.clock().toISOString();
    const task: BoardTask = {
      id: randomUUID(),
      title: trimmed,
      status: "todo",
      ...(assignee ? { assignee } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.state.tasks.unshift(task);
    await this.save();
    return structuredClone(task);
  }

  async updateTask(id: string, patch: { title?: string; status?: TaskStatus; assignee?: string }): Promise<BoardTask | null> {
    await this.load();
    const task = this.state.tasks.find((t) => t.id === id);
    if (!task) return null;
    if (patch.title !== undefined && patch.title.trim()) task.title = patch.title.trim();
    if (patch.status && ["todo", "in_progress", "done", "blocked"].includes(patch.status)) task.status = patch.status;
    if (patch.assignee !== undefined) task.assignee = patch.assignee;
    task.updatedAt = this.clock().toISOString();
    await this.save();
    return structuredClone(task);
  }

  async registerRun(input: { label: string; agentId: string; machine?: string; orderId?: string }): Promise<AgentRunRecord> {
    await this.load();
    const run: AgentRunRecord = {
      id: randomUUID(),
      label: input.label.trim() || input.agentId,
      agentId: input.agentId,
      machine: input.machine?.trim() || "local",
      status: "running",
      startedAt: this.clock().toISOString(),
      ...(input.orderId ? { orderId: input.orderId } : {}),
    };
    this.state.runs.unshift(run);
    await this.save();
    return structuredClone(run);
  }

  /** Private completion path bound exclusively to the trusted injected runner callback. */
  private async applyExecutorCompletion(
    runId: string,
    result: BoardRunCompletion,
  ): Promise<AgentRunRecord | null> {
    await this.load();
    const run = this.state.runs.find((r) => r.id === runId);
    if (!run || run.status !== "running") return null;
    run.status = result.status;
    run.endedAt = this.clock().toISOString();
    run.provenance = "executor";
    if (result.document?.trim()) run.document = result.document.trim();
    if (result.error?.trim()) run.error = result.error.trim();
    if (run.orderId) {
      const order = this.state.orders.find((o) => o.id === run.orderId);
      if (order) order.status = result.status === "done" ? "done" : "queued";
    }
    await this.save();
    return structuredClone(run);
  }

  /** A-052: runs from local or remote machines stop through the same Stop action. */
  async stopRun(runId: string): Promise<AgentRunRecord | null> {
    await this.load();
    const run = this.state.runs.find((r) => r.id === runId);
    if (!run) return null;
    if (run.status === "running") {
      run.status = "stopped";
      run.endedAt = this.clock().toISOString();
      await this.onStopRun?.(structuredClone(run));
      await this.save();
    }
    return structuredClone(run);
  }

  async addStickyNote(text: string, color = "amber", x = 0, y = 0): Promise<StickyNote> {
    await this.load();
    const trimmed = text.trim();
    if (!trimmed) throw new Error("empty_note");
    const note: StickyNote = { id: randomUUID(), text: trimmed, color, x, y, createdAt: this.clock().toISOString() };
    this.state.notes.unshift(note);
    await this.save();
    return structuredClone(note);
  }

  async addReminder(title: string, dueAt: string): Promise<BoardReminder> {
    await this.load();
    const trimmed = title.trim();
    if (!trimmed) throw new Error("empty_reminder");
    const rem: BoardReminder = { id: randomUUID(), title: trimmed, dueAt, done: false };
    this.state.reminders.unshift(rem);
    await this.save();
    return structuredClone(rem);
  }

  async addWhiteboardItem(item: Omit<WhiteboardItem, "id">): Promise<WhiteboardItem> {
    await this.load();
    const created: WhiteboardItem = { id: randomUUID(), ...item };
    this.state.whiteboard.push(created);
    await this.save();
    return structuredClone(created);
  }

  async createOrder(title: string, targetAgent: string, payload: Record<string, unknown> = {}): Promise<BoardOrder> {
    await this.load();
    const trimmed = title.trim();
    if (!trimmed) throw new Error("empty_order");
    const order: BoardOrder = {
      id: randomUUID(),
      title: trimmed,
      targetAgent: targetAgent.trim() || this.defaultConnectorId?.()?.trim() || "primary",
      payload: structuredClone(payload),
      status: "queued",
      createdAt: this.clock().toISOString(),
    };
    this.state.orders.unshift(order);
    await this.save();
    return structuredClone(order);
  }

  async dispatchOrder(orderId: string, machine = "local"): Promise<DispatchOrderResult> {
    await this.load();
    const order = this.state.orders.find((o) => o.id === orderId);
    if (!order) return { dispatched: false, reason: "not_found" };
    if (order.status !== "queued") return { dispatched: false, reason: "not_queued", order: structuredClone(order) };
    if (!this.runner) {
      // Never fake a running run when no trusted executor is connected.
      return { dispatched: false, reason: "executor_not_connected", order: structuredClone(order) };
    }
    const run = await this.registerRun({
      label: order.title,
      agentId: order.targetAgent,
      machine,
      orderId: order.id,
    });
    order.status = "dispatched";
    order.runId = run.id;
    order.dispatchedAt = this.clock().toISOString();
    await this.save();

    let settled = false;
    const onComplete = async (result: BoardRunCompletion): Promise<AgentRunRecord | null> => {
      if (settled) return null;
      settled = true;
      return this.applyExecutorCompletion(run.id, result);
    };

    try {
      const outcome = await this.runner.execute(structuredClone(order), structuredClone(run), onComplete);
      if (outcome && "status" in outcome && (outcome.status === "done" || outcome.status === "failed")) {
        await onComplete(outcome);
      }
    } catch (err: unknown) {
      await onComplete({ status: "failed", error: err instanceof Error ? err.message : "executor_error" });
    }

    const latestOrder = this.state.orders.find((o) => o.id === order.id) ?? order;
    const latestRun = this.state.runs.find((r) => r.id === run.id) ?? run;
    return { dispatched: true, order: structuredClone(latestOrder), run: structuredClone(latestRun) };
  }
}

// ── core/modules sandbox entrypoints ───────────────────────────────────────
export function smoke(): boolean {
  return typeof BoardStore === "function";
}

export async function handle(action: string, payload: Record<string, unknown> | null): Promise<unknown> {
  const store = new BoardStore();
  if (action === "ping") return { module: "caesar-board", ok: true };
  if (action === "create_task" && typeof payload?.title === "string") {
    return store.addTask(payload.title);
  }
  return { module: "caesar-board", action, state: await store.getState() };
}
