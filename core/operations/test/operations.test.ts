import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  OperationsHub,
  SpendTracker,
  createOperationsApi,
  estimateCostUsd,
  resolveModelRate,
  type CrewStatusItem,
  type OperationsSummary,
  type WaitingItem,
  type WorkItem,
} from "../src/index.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "caesar-operations-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("SpendTracker", () => {
  test("computes $0 for local/ollama/hermes and accurate estimates for cloud and fallback models", async () => {
    expect(resolveModelRate("local").local).toBe(true);
    expect(resolveModelRate("ollama/qwen2.5-coder:32b").local).toBe(true);
    expect(resolveModelRate("hermes-3-8b").local).toBe(true);

    expect(estimateCostUsd("local", 1_000_000, 1_000_000)).toBe(0);
    expect(estimateCostUsd("ollama/llama3.3", 500_000, 250_000)).toBe(0);
    expect(estimateCostUsd("hermes", 100_000, 50_000)).toBe(0);

    // Claude Sonnet 4: $3/1M in, $15/1M out => 1M in + 1M out = $18
    expect(estimateCostUsd("claude-sonnet-4", 1_000_000, 1_000_000)).toBe(18);
    // Codex: $2.50/1M in, $10/1M out => 1M in + 1M out = $12.50
    expect(estimateCostUsd("codex", 1_000_000, 1_000_000)).toBe(12.5);
    // Grok 3 Mini: $0.30/1M in, $0.50/1M out => 1M in + 1M out = $0.80
    expect(estimateCostUsd("grok-3-mini", 1_000_000, 1_000_000)).toBe(0.8);
    // Agy: $1.25/1M in, $10/1M out => 1M in + 1M out = $11.25
    expect(estimateCostUsd("agy", 1_000_000, 1_000_000)).toBe(11.25);
    // Unknown cloud fallback: $3/1M in, $15/1M out
    expect(estimateCostUsd("unknown-cloud-xyz", 1_000_000, 0)).toBe(3);

    const tracker = new SpendTracker({ clock: () => Date.parse("2026-12-08T12:00:00Z") });
    const localRec = await tracker.record({
      connectorId: "ollama-local",
      modelId: "ollama/qwen2.5",
      inputTokens: 20_000,
      outputTokens: 5_000,
    });
    expect(localRec.costUsd).toBe(0);

    const cloudRec = await tracker.record({
      connectorId: "claude-main",
      modelId: "claude-sonnet-4",
      inputTokens: 500_000,
      outputTokens: 100_000,
    });
    // 0.5 * 3 + 0.1 * 15 = 1.5 + 1.5 = 3.0
    expect(cloudRec.costUsd).toBe(3);
  });

  test("rolls up daily, weekly, monthly totals, PLN conversion, byConnector, and budget alerts", async () => {
    let nowMs = Date.parse("2026-12-10T15:00:00Z");
    const tracker = new SpendTracker({
      plnRate: 4.0,
      clock: () => nowMs,
    });

    // Previous month — excluded from today, week, month
    await tracker.record({
      connectorId: "claude",
      modelId: "claude-sonnet-4",
      inputTokens: 100_000,
      outputTokens: 100_000,
      costUsd: 20,
      recordedAt: "2026-11-20T10:00:00Z",
    });

    // Earlier this month, older than 7 days — in month only
    await tracker.record({
      connectorId: "claude",
      modelId: "claude-sonnet-4",
      inputTokens: 100_000,
      outputTokens: 50_000,
      costUsd: 10,
      recordedAt: "2026-12-01T08:00:00Z",
    });

    // 3 days ago — in week and month
    await tracker.record({
      connectorId: "codex",
      modelId: "codex",
      inputTokens: 200_000,
      outputTokens: 100_000,
      costUsd: 5,
      recordedAt: "2026-12-07T09:00:00Z",
    });

    // Today — in today, week, and month
    await tracker.record({
      connectorId: "claude",
      modelId: "claude-sonnet-4",
      inputTokens: 50_000,
      outputTokens: 50_000,
      costUsd: 2.5,
      recordedAt: "2026-12-10T10:00:00Z",
    });

    // Today local ($0) — still counted in byConnector tokens/calls
    await tracker.record({
      connectorId: "hermes",
      modelId: "hermes",
      inputTokens: 12_000,
      outputTokens: 3_000,
      recordedAt: "2026-12-10T11:00:00Z",
    });

    const noBudget = tracker.summary(nowMs);
    expect(noBudget.todayUsd).toBe(2.5);
    expect(noBudget.weekUsd).toBe(7.5);
    expect(noBudget.monthUsd).toBe(17.5);
    expect(noBudget.todayPln).toBe(10);
    expect(noBudget.monthPln).toBe(70);
    expect(noBudget.plnRate).toBe(4);
    expect(noBudget.monthlyBudgetUsd).toBeNull();
    expect(noBudget.budgetUsedPercent).toBeNull();
    expect(noBudget.alert).toBe("ok");
    expect(noBudget.byConnector).toEqual([
      { connectorId: "claude", tokens: 250_000, costUsd: 12.5, calls: 2 },
      { connectorId: "codex", tokens: 300_000, costUsd: 5, calls: 1 },
      { connectorId: "hermes", tokens: 15_000, costUsd: 0, calls: 1 },
    ]);

    // Budget ok (< 80%)
    await tracker.setBudget(50);
    const okSummary = tracker.summary(nowMs);
    expect(okSummary.budgetUsedPercent).toBe(35);
    expect(okSummary.alert).toBe("ok");

    // Budget warning (>= 80% and < 100%)
    await tracker.setBudget(20);
    const warnSummary = tracker.summary(nowMs);
    expect(warnSummary.budgetUsedPercent).toBe(87.5);
    expect(warnSummary.alert).toBe("warning");

    // Budget exceeded (>= 100%)
    await tracker.setBudget(15);
    const exceededSummary = tracker.summary(nowMs);
    expect(exceededSummary.budgetUsedPercent).toBe(116.67);
    expect(exceededSummary.alert).toBe("exceeded");

    // listRecent returns newest first
    const recent = tracker.listRecent(2);
    expect(recent).toHaveLength(2);
    expect(recent[0]!.connectorId).toBe("hermes");
    expect(recent[1]!.connectorId).toBe("claude");
  });

  test("persists atomically with 0o600 permissions and recovers cleanly from corrupt JSON", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, "state", "spend.json");
    const fixedNow = Date.parse("2026-12-08T14:00:00Z");

    const tracker = new SpendTracker({ filePath, clock: () => fixedNow });
    await tracker.load();
    await tracker.setBudget(100);
    await tracker.record({
      connectorId: "agy",
      modelId: "agy",
      inputTokens: 400_000,
      outputTokens: 100_000,
    });

    if (process.platform !== "win32") {
      const st = await stat(filePath);
      expect(st.mode & 0o777).toBe(0o600);
    }

    const reloaded = new SpendTracker({ filePath, clock: () => fixedNow });
    await reloaded.load();
    expect(reloaded.recoveredFromCorrupt).toBe(false);
    expect(reloaded.getMonthlyBudgetUsd()).toBe(100);
    expect(reloaded.listRecent()).toHaveLength(1);
    expect(reloaded.summary().monthUsd).toBe(1.5);

    // Corrupt JSON recovery
    await writeFile(filePath, "{not-valid-json", { mode: 0o600 });
    const recovered = new SpendTracker({ filePath, clock: () => fixedNow });
    await recovered.load();
    expect(recovered.recoveredFromCorrupt).toBe(true);
    expect(recovered.getMonthlyBudgetUsd()).toBeNull();
    expect(recovered.listRecent()).toEqual([]);
    expect(recovered.summary().monthUsd).toBe(0);
  });
});

describe("OperationsHub & SSE live push", () => {
  test("aggregates waiting, bucketed work, crew, and spend, and pushes SSE updates with clean abort cleanup", async () => {
    let nowMs = Date.parse("2026-12-08T18:00:00Z");
    const spend = new SpendTracker({ clock: () => nowMs });

    const waitingItems: WaitingItem[] = [
      {
        id: "w1",
        kind: "approval",
        title: "Approve production deploy",
        detail: "Deploy release 1.2.0",
        source: "missions",
        createdAt: "2026-12-08T17:50:00Z",
        actionPath: "/api/approvals/w1",
      },
    ];
    const workItems: WorkItem[] = [
      { id: "m1", kind: "mission", title: "Ship Ops Hub", status: "running", owner: "codex", progress: 65, updatedAt: "2026-12-08T17:55:00Z" },
      { id: "m2", kind: "order", title: "Audit logs", status: "queued", owner: "claude", updatedAt: "2026-12-08T17:40:00Z" },
      { id: "m3", kind: "mission", title: "Diff review", status: "review", owner: "agy", progress: 90, updatedAt: "2026-12-08T17:45:00Z" },
      { id: "m4", kind: "order", title: "Backup check", status: "done", owner: "hermes", progress: 100, updatedAt: "2026-12-08T17:00:00Z" },
    ];
    const crewItems: CrewStatusItem[] = [
      { id: "c1", name: "Codex", role: "Builder", enabled: true, primary: true, status: "working", activeWork: "Ship Ops Hub" },
      { id: "c2", name: "Hermes", role: "Local Ops", enabled: true, primary: false, status: "idle" },
    ];

    const hub = new OperationsHub({
      getWaiting: async () => waitingItems,
      getWork: async () => workItems,
      getCrew: async () => crewItems,
      spend,
      clock: () => nowMs,
    });

    const summary = await hub.getSummary();
    expect(summary.generatedAt).toBe("2026-12-08T18:00:00.000Z");
    expect(summary.waitingCount).toBe(1);
    expect(summary.work.queued).toHaveLength(1);
    expect(summary.work.running).toHaveLength(1);
    expect(summary.work.review).toHaveLength(1);
    expect(summary.work.done).toHaveLength(1);
    expect(summary.crew).toHaveLength(2);

    const api = createOperationsApi({
      hub,
      spend,
      authorize: (req) => req.headers.get("x-role") === "owner",
    });

    const controller = new AbortController();
    const sseRes = await api(
      new Request("http://localhost/api/operations/events", {
        method: "GET",
        headers: { "x-role": "owner" },
        signal: controller.signal,
      }),
    );

    expect(sseRes).not.toBeNull();
    expect(sseRes!.status).toBe(200);
    expect(sseRes!.headers.get("content-type")).toContain("text/event-stream");
    expect(hub.subscriberCount).toBe(1);

    const reader = sseRes!.body!.getReader();
    const decoder = new TextDecoder();

    // 1. Initial SSE event
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    const firstText = decoder.decode(firstChunk.value);
    expect(firstText).toContain("event: summary\n");
    const firstDataLine = firstText.split("\n").find((l) => l.startsWith("data: "));
    expect(firstDataLine).toBeDefined();
    const firstPayload = JSON.parse(firstDataLine!.slice(6)) as OperationsSummary;
    expect(firstPayload.waitingCount).toBe(1);

    // 2. Mutate state + hub.notify() -> live push arrives
    waitingItems.push({
      id: "w2",
      kind: "mail_confirm",
      title: "Send weekly update",
      detail: "Confirm outbound mail",
      source: "mail",
      createdAt: "2026-12-08T18:01:00Z",
    });
    nowMs = Date.parse("2026-12-08T18:01:00Z");
    hub.notify();

    const secondChunk = await reader.read();
    expect(secondChunk.done).toBe(false);
    const secondText = decoder.decode(secondChunk.value);
    const secondDataLine = secondText.split("\n").find((l) => l.startsWith("data: "));
    expect(secondDataLine).toBeDefined();
    const secondPayload = JSON.parse(secondDataLine!.slice(6)) as OperationsSummary;
    expect(secondPayload.waitingCount).toBe(2);
    expect(secondPayload.generatedAt).toBe("2026-12-08T18:01:00.000Z");

    // 3. Abort request signal -> cleans up subscriber and ends stream
    controller.abort();
    expect(hub.subscriberCount).toBe(0);
    const finalChunk = await reader.read();
    expect(finalChunk.done).toBe(true);
  });
});

describe("Operations SSE keepalive", () => {
  test("sends a comment ping before Bun's 10s idle timeout closes a quiet stream", async () => {
    const spend = new SpendTracker({ clock: () => Date.parse("2026-12-08T19:00:00Z") });
    const hub = new OperationsHub({ spend, clock: () => Date.parse("2026-12-08T19:00:00Z") });
    const api = createOperationsApi({ hub, spend, authorize: () => true });
    const controller = new AbortController();
    const res = await api(new Request("http://localhost/api/operations/events", { signal: controller.signal }));
    const reader = res!.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain("event: summary\n");
    const started = Date.now();
    const ping = await reader.read();
    expect(decoder.decode(ping.value)).toBe(": ping\n\n");
    expect(Date.now() - started).toBeLessThan(10_000);
    controller.abort();
    expect((await reader.read()).done).toBe(true);
  }, 12_000);
});

describe("Operations HTTP API owner-only auth & validation", () => {
  test("enforces 403 owner_only for non-owners and 200 for owner across all endpoints", async () => {
    const spend = new SpendTracker({ clock: () => Date.parse("2026-12-08T19:00:00Z") });
    const hub = new OperationsHub({
      spend,
      clock: () => Date.parse("2026-12-08T19:00:00Z"),
    });
    const api = createOperationsApi({
      hub,
      spend,
      authorize: (req) => req.headers.get("authorization") === "Bearer owner-token",
    });

    // Unrelated route returns null
    const unrelated = await api(new Request("http://localhost/api/other"));
    expect(unrelated).toBeNull();

    const agentHeaders = {
      authorization: "Bearer agent-token",
      "content-type": "application/json",
    };

    // All endpoints reject non-owners with 403 owner_only
    const blockedRequests = [
      new Request("http://localhost/api/operations/summary", { method: "GET", headers: agentHeaders }),
      new Request("http://localhost/api/operations/events", { method: "GET", headers: agentHeaders }),
      new Request("http://localhost/api/operations/spend", { method: "GET", headers: agentHeaders }),
      new Request("http://localhost/api/operations/spend/record", {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify({ connectorId: "claude", modelId: "claude-sonnet-4", inputTokens: 1000, outputTokens: 500 }),
      }),
      new Request("http://localhost/api/operations/spend/budget", {
        method: "PUT",
        headers: agentHeaders,
        body: JSON.stringify({ monthlyBudgetUsd: 50 }),
      }),
    ];

    for (const req of blockedRequests) {
      const res = await api(req);
      expect(res).not.toBeNull();
      expect(res!.status).toBe(403);
      const body = (await res!.json()) as { ok: boolean; error: string };
      expect(body).toEqual({ ok: false, error: "owner_only" });
    }
    expect(hub.subscriberCount).toBe(0);

    const ownerHeaders = {
      authorization: "Bearer owner-token",
      "content-type": "application/json",
    };

    // Owner GET summary -> 200
    const summaryRes = await api(
      new Request("http://localhost/api/operations/summary", { method: "GET", headers: ownerHeaders }),
    );
    expect(summaryRes!.status).toBe(200);
    const summaryBody = (await summaryRes!.json()) as { ok: boolean; summary: OperationsSummary };
    expect(summaryBody.ok).toBe(true);
    expect(summaryBody.summary.waitingCount).toBe(0);

    // Owner POST /spend/record validates positive finite numbers
    const badNegative = await api(
      new Request("http://localhost/api/operations/spend/record", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ connectorId: "claude", modelId: "claude-sonnet-4", inputTokens: -10, outputTokens: 100 }),
      }),
    );
    expect(badNegative!.status).toBe(400);

    const badZeros = await api(
      new Request("http://localhost/api/operations/spend/record", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ connectorId: "claude", modelId: "claude-sonnet-4", inputTokens: 0, outputTokens: 0 }),
      }),
    );
    expect(badZeros!.status).toBe(400);

    // Owner valid POST /spend/record -> 200
    const recordRes = await api(
      new Request("http://localhost/api/operations/spend/record", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          connectorId: "claude",
          modelId: "claude-sonnet-4",
          inputTokens: 1_000_000,
          outputTokens: 0,
        }),
      }),
    );
    expect(recordRes!.status).toBe(200);
    const recordBody = (await recordRes!.json()) as { ok: boolean; record: { costUsd: number } };
    expect(recordBody.ok).toBe(true);
    expect(recordBody.record.costUsd).toBe(3);

    // Owner PUT /spend/budget validation & update
    const badBudget = await api(
      new Request("http://localhost/api/operations/spend/budget", {
        method: "PUT",
        headers: ownerHeaders,
        body: JSON.stringify({ monthlyBudgetUsd: 0 }),
      }),
    );
    expect(badBudget!.status).toBe(400);

    const budgetRes = await api(
      new Request("http://localhost/api/operations/spend/budget", {
        method: "PUT",
        headers: ownerHeaders,
        body: JSON.stringify({ monthlyBudgetUsd: 10 }),
      }),
    );
    expect(budgetRes!.status).toBe(200);
    const budgetBody = (await budgetRes!.json()) as { ok: boolean; monthlyBudgetUsd: number };
    expect(budgetBody.ok).toBe(true);
    expect(budgetBody.monthlyBudgetUsd).toBe(10);

    // Owner GET /spend -> 200 with summary & recent
    const spendRes = await api(
      new Request("http://localhost/api/operations/spend?limit=10", { method: "GET", headers: ownerHeaders }),
    );
    expect(spendRes!.status).toBe(200);
    const spendBody = (await spendRes!.json()) as {
      ok: boolean;
      summary: { monthUsd: number; monthlyBudgetUsd: number };
      recent: Array<{ connectorId: string }>;
    };
    expect(spendBody.ok).toBe(true);
    expect(spendBody.summary.monthUsd).toBe(3);
    expect(spendBody.summary.monthlyBudgetUsd).toBe(10);
    expect(spendBody.recent).toHaveLength(1);

    // Owner SSE -> 200
    const abortCtrl = new AbortController();
    const sseRes = await api(
      new Request("http://localhost/api/operations/events", {
        method: "GET",
        headers: ownerHeaders,
        signal: abortCtrl.signal,
      }),
    );
    expect(sseRes!.status).toBe(200);
    abortCtrl.abort();
    expect(hub.subscriberCount).toBe(0);
  });
});
