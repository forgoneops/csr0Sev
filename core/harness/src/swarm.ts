import { randomUUID } from "node:crypto";
import type { SwarmRunResult, SwarmTask, SwarmTaskResult } from "./types.ts";

export interface SwarmConnectorRegistry {
  isEnabled(id: string): boolean;
  getPrimaryConnectorId(): string | null;
}

export type SwarmTaskRunner = (args: {
  task: SwarmTask;
  connectorId: string;
  signal?: AbortSignal;
}) => Promise<string> | string;

export interface SwarmDispatcherOptions {
  registry: SwarmConnectorRegistry;
  runTask: SwarmTaskRunner;
  maxConcurrency?: number;
  clock?: () => Date;
}

export class SwarmDispatcher {
  private readonly registry: SwarmConnectorRegistry;
  private readonly runTask: SwarmTaskRunner;
  private readonly maxConcurrency: number;
  private readonly clock: () => Date;

  constructor(options: SwarmDispatcherOptions) {
    this.registry = options.registry;
    this.runTask = options.runTask;
    this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 4));
    this.clock = options.clock ?? (() => new Date());
  }

  async dispatch(
    tasks: SwarmTask[],
    opts?: { signal?: AbortSignal; maxConcurrency?: number },
  ): Promise<SwarmRunResult> {
    const runId = randomUUID();
    const startedAt = this.clock().toISOString();
    const concurrency = Math.max(
      1,
      Math.floor(opts?.maxConcurrency ?? this.maxConcurrency),
    );

    const results: SwarmTaskResult[] = new Array(tasks.length);
    let nextIndex = 0;

    const executeOne = async (index: number): Promise<void> => {
      const task = tasks[index]!;
      const explicitId = typeof task.connectorId === "string" ? task.connectorId.trim() : "";
      const connectorId = explicitId || this.registry.getPrimaryConnectorId() || "";

      if (!connectorId) {
        results[index] = {
          id: task.id,
          connectorId: "",
          status: "refused",
          error: "no_enabled_connector",
          durationMs: 0,
        };
        return;
      }

      if (!this.registry.isEnabled(connectorId)) {
        results[index] = {
          id: task.id,
          connectorId,
          status: "refused",
          error: "connector_disabled",
          durationMs: 0,
        };
        return;
      }

      const startMs = Date.now();
      try {
        const output = await this.runTask({
          task,
          connectorId,
          signal: opts?.signal,
        });
        results[index] = {
          id: task.id,
          connectorId,
          status: "completed",
          output,
          durationMs: Math.max(0, Date.now() - startMs),
        };
      } catch (err: unknown) {
        results[index] = {
          id: task.id,
          connectorId,
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
          durationMs: Math.max(0, Date.now() - startMs),
        };
      }
    };

    const worker = async (): Promise<void> => {
      while (true) {
        const current = nextIndex;
        if (current >= tasks.length) return;
        nextIndex += 1;
        await executeOne(current);
      }
    };

    const workerCount = Math.min(concurrency, tasks.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const finishedAt = this.clock().toISOString();
    const completedCount = results.filter((r) => r.status === "completed").length;

    let status: SwarmRunResult["status"];
    if (results.length === 0 || completedCount === results.length) {
      status = "completed";
    } else if (completedCount === 0) {
      status = "failed";
    } else {
      status = "partial";
    }

    return {
      runId,
      status,
      tasks: results,
      startedAt,
      finishedAt,
    };
  }
}
