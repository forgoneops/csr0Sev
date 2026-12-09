import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardStore } from "../src/index.ts";

let dir = "";
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

describe("modules/caesar-board (A-052, A-288)", () => {
  test("manages owner tasks, remote runs with shared Stop, sticky notes, reminders, whiteboard, and order dispatch", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-board-"));
    const stoppedRuns: string[] = [];
    const filePath = join(dir, "board.json");
    const board = new BoardStore({
      filePath,
      onStopRun: (run) => { stoppedRuns.push(`${run.machine}:${run.id}`); },
    });

    const task = await board.addTask("Ship Slice 6", "owner");
    expect(task.status).toBe("todo");
    const updated = await board.updateTask(task.id, { status: "in_progress" });
    expect(updated?.status).toBe("in_progress");

    // A-052: run started on another machine shows and stops with the same Stop
    const remoteRun = await board.registerRun({ label: "Nightly build", agentId: "claude", machine: "vps-01" });
    expect(remoteRun.status).toBe("running");
    const stopped = await board.stopRun(remoteRun.id);
    expect(stopped?.status).toBe("stopped");
    expect(stoppedRuns).toEqual([`vps-01:${remoteRun.id}`]);

    // A-288: sticky notes, reminders, whiteboard, orders & dispatcher
    const note = await board.addStickyNote("Check release notes", "amber", 10, 20);
    const rem = await board.addReminder("Demo call", "2026-12-08T09:00:00Z");
    const wb = await board.addWhiteboardItem({ kind: "card", label: "Architecture", x: 0, y: 0, w: 200, h: 120 });
    const order = await board.createOrder("Audit dependencies", "codex", { scope: "core" });

    // Without a trusted injected runner, dispatchOrder refuses to fake a running run and keeps order queued
    expect(board.hasRunner()).toBe(false);
    const noRunner = await board.dispatchOrder(order.id, "local");
    expect(noRunner.dispatched).toBe(false);
    if (!noRunner.dispatched) expect(noRunner.reason).toBe("executor_not_connected");
    expect((await board.getState()).orders.find((o) => o.id === order.id)?.status).toBe("queued");
    expect((await board.getState()).runs.length).toBe(1); // only the earlier remoteRun

    // Reload with a trusted injected BoardOrderRunner -> completion happens ONLY via runner callback
    const callbacks = new Map<string, (res: { status: "done" | "failed"; document?: string; error?: string }) => Promise<unknown>>();
    const reloaded = new BoardStore({
      filePath,
      runner: {
        execute(_order, run, onComplete) {
          callbacks.set(run.id, onComplete);
          return { started: true };
        },
      },
    });
    expect(reloaded.hasRunner()).toBe(true);
    const dispatched = await reloaded.dispatchOrder(order.id, "local");
    expect(dispatched.dispatched).toBe(true);
    if (!dispatched.dispatched) throw new Error("expected dispatch");
    expect(dispatched.order.status).toBe("dispatched");
    expect(dispatched.run.orderId).toBe(order.id);

    const state = await reloaded.getState();
    expect(state.tasks.length).toBe(1);
    expect(state.runs.length).toBe(2);
    expect(state.notes[0]?.id).toBe(note.id);
    expect(state.reminders[0]?.id).toBe(rem.id);
    expect(state.whiteboard[0]?.id).toBe(wb.id);
    expect(state.orders[0]?.runId).toBe(dispatched.run.id);

    // Trusted executor failure callback resets order to queued for retry
    const failed = (await callbacks.get(dispatched.run.id)!({ status: "failed", error: "worker_timeout" })) as any;
    expect(failed?.status).toBe("failed");
    expect(failed?.error).toBe("worker_timeout");
    expect(failed?.provenance).toBe("executor");
    expect((await reloaded.getState()).orders.find((o) => o.id === order.id)?.status).toBe("queued");

    // Re-dispatch and complete via trusted executor callback with document
    const retry = await reloaded.dispatchOrder(order.id, "local");
    expect(retry.dispatched).toBe(true);
    if (!retry.dispatched) throw new Error("expected retry dispatch");
    const done = (await callbacks.get(retry.run.id)!({ status: "done", document: "docs/audit.md" })) as any;
    expect(done?.status).toBe("done");
    expect(done?.document).toBe("docs/audit.md");
    expect(done?.provenance).toBe("executor");
    expect((await reloaded.getState()).orders.find((o) => o.id === order.id)?.status).toBe("done");
  });
});
