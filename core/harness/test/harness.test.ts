import { describe, expect, test } from "bun:test";
import {
  CaesarToolRegistry,
  ConsolidationError,
  MemoryConsolidator,
  SwarmDispatcher,
  VerificationGate,
  createBuiltinCaesarTools,
  createHarnessApi,
  type SwarmConnectorRegistry,
} from "../src/index.ts";

describe("CaesarToolRegistry & builtin universal tools", () => {
  test("registers, lists, gets, unregisters, and invokes read/write tools with approval gate", async () => {
    const registry = new CaesarToolRegistry();

    registry.register({
      id: "demo.read",
      name: "Demo Read",
      description: { en: "Read demo state", pl: "Odczytaj stan demo" },
      risk: "read",
      requiresApproval: false,
      inputSchema: { type: "object", properties: {} },
      execute: () => ({ status: "ok" }),
    });

    registry.register({
      id: "demo.exec",
      name: "Demo Exec",
      description: { en: "Run command", pl: "Uruchom polecenie" },
      risk: "exec",
      requiresApproval: true,
      inputSchema: { type: "object", properties: { cmd: { type: "string" } } },
      execute: (args) => ({ ran: args.cmd }),
    });

    registry.register({
      id: "demo.crash",
      name: "Demo Crash",
      description: { en: "Always throws", pl: "Zawsze rzuca błąd" },
      risk: "read",
      requiresApproval: false,
      inputSchema: { type: "object", properties: {} },
      execute: () => {
        throw new Error("boom");
      },
    });

    expect(registry.list().map((t) => t.id)).toEqual(["demo.read", "demo.exec", "demo.crash"]);
    expect(registry.get("demo.read")?.name).toBe("Demo Read");

    const readRes = await registry.invoke("demo.read");
    expect(readRes).toEqual({ ok: true, toolId: "demo.read", data: { status: "ok" } });

    const deniedRes = await registry.invoke("demo.exec", { cmd: "echo hi" });
    expect(deniedRes).toEqual({ ok: false, error: "approval_required", toolId: "demo.exec" });

    const approvedRes = await registry.invoke(
      "demo.exec",
      { cmd: "echo hi" },
      { approved: true },
    );
    expect(approvedRes).toEqual({
      ok: true,
      toolId: "demo.exec",
      data: { ran: "echo hi" },
    });

    const missingRes = await registry.invoke("does.not.exist");
    expect(missingRes).toEqual({
      ok: false,
      error: "tool_not_found",
      toolId: "does.not.exist",
    });

    const crashRes = await registry.invoke("demo.crash");
    expect(crashRes).toEqual({
      ok: false,
      error: "tool_execution_failed",
      toolId: "demo.crash",
      detail: "boom",
    });

    expect(registry.unregister("demo.crash")).toBe(true);
    expect(registry.get("demo.crash")).toBeUndefined();
  });

  test("createBuiltinCaesarTools registers all 7 universal CAESAR tools", async () => {
    const proposals: Array<{ path: string; content: string; sourceAgent: string }> = [];
    const orders: Array<{ title: string; detail?: string; assignee?: string }> = [];

    const registry = createBuiltinCaesarTools({
      listWorkspaces: () => [{ id: "ws-main", name: "Main" }],
      recallBrain: ({ query }) => [{ path: "notes/plan.md", match: query }],
      proposeBrain: (p) => {
        proposals.push(p);
        return { queued: true, path: p.path };
      },
      orderBoard: (o) => {
        orders.push(o);
        return { orderId: "ord-1", title: o.title };
      },
      missionStatus: ({ missionId }) => ({ missionId: missionId ?? "active", state: "running" }),
      searchQuery: ({ query }) => ({ query, hits: 2 }),
      runDoctor: () => ({ healthy: true }),
    });

    const ids = registry.list().map((t) => t.id);
    expect(ids).toEqual([
      "workspace.list",
      "brain.recall",
      "brain.propose",
      "board.order",
      "mission.status",
      "search.query",
      "doctor.run",
    ]);

    expect((await registry.invoke("workspace.list")).ok).toBe(true);
    expect((await registry.invoke("brain.recall", { query: "harness" })).ok).toBe(true);
    expect((await registry.invoke("mission.status")).ok).toBe(true);
    expect((await registry.invoke("search.query", { query: "tools" })).ok).toBe(true);
    expect((await registry.invoke("doctor.run")).ok).toBe(true);

    // Write tools require approval
    expect(
      await registry.invoke("brain.propose", { path: "notes/a.md", content: "# Hi" }),
    ).toEqual({ ok: false, error: "approval_required", toolId: "brain.propose" });
    expect(await registry.invoke("board.order", { title: "Ship harness" })).toEqual({
      ok: false,
      error: "approval_required",
      toolId: "board.order",
    });

    // Approved invocations succeed
    const propRes = await registry.invoke(
      "brain.propose",
      { path: "notes/a.md", content: "# Hi" },
      { approved: true, connectorId: "grok" },
    );
    expect(propRes.ok).toBe(true);
    expect(proposals).toEqual([{ path: "notes/a.md", content: "# Hi", sourceAgent: "grok" }]);

    const orderRes = await registry.invoke(
      "board.order",
      { title: "Ship harness", assignee: "openbot" },
      { approved: true },
    );
    expect(orderRes.ok).toBe(true);
    expect(orders).toEqual([{ title: "Ship harness", assignee: "openbot" }]);
  });
});

describe("VerificationGate", () => {
  const fixedClock = () => new Date("2026-12-08T16:00:00.000Z");

  test("passes when all required checks pass with concrete evidence", () => {
    const gate = new VerificationGate({ clock: fixedClock });
    const report = gate.evaluate([
      {
        id: "unit-tests",
        label: "Bun test suite",
        passed: true,
        evidence: "12 pass, 0 fail",
        required: true,
      },
      {
        id: "optional-lint",
        label: "Optional style check",
        passed: false,
        evidence: "minor warning",
        required: false,
      },
    ]);

    expect(report.verdict).toBe("pass");
    expect(report.missingEvidence).toEqual([]);
    expect(report.checkedAt).toBe("2026-12-08T16:00:00.000Z");
  });

  test("fails closed when a passed check has empty or whitespace-only evidence", () => {
    const gate = new VerificationGate({ clock: fixedClock });
    const report = gate.evaluate([
      {
        id: "claim-done",
        label: "Agent claims done",
        passed: true,
        evidence: "   ",
        required: true,
      },
    ]);

    expect(report.verdict).toBe("fail");
    expect(report.missingEvidence).toEqual(["claim-done"]);
  });

  test("fails closed when a required check fails or no checks are provided", () => {
    const gate = new VerificationGate({ clock: fixedClock });

    const emptyReport = gate.evaluate([]);
    expect(emptyReport.verdict).toBe("fail");
    expect(emptyReport.missingEvidence).toEqual(["no_checks_provided"]);

    const failedRequired = gate.evaluate([
      {
        id: "build",
        label: "Typecheck",
        passed: false,
        evidence: "TS2322 in src/index.ts",
        required: true,
      },
    ]);
    expect(failedRequired.verdict).toBe("fail");
    expect(failedRequired.missingEvidence).toEqual([]);
  });
});

describe("MemoryConsolidator", () => {
  const fixedClock = () => new Date("2026-12-08T16:00:00.000Z");

  test("distills facts and decisions into clean Markdown and submits via propose callback", async () => {
    const submitted: Array<{ path: string; content: string; sourceAgent: string }> = [];
    const consolidator = new MemoryConsolidator({
      clock: fixedClock,
      propose: (path, content, sourceAgent) => {
        submitted.push({ path, content, sourceAgent });
      },
    });

    const proposal = await consolidator.consolidate({
      sessionId: "Mission_42",
      sourceConnectorId: "grok",
      summary: "Built the universal CAESAR harness package.",
      facts: ["All 7 builtin tools share one schema", "All 7 builtin tools share one schema", ""],
      decisions: ["Always route memory writes through Brain proposals"],
    });

    expect(proposal.path).toBe("consolidation/2026-12-08-mission_42.md");
    expect(proposal.sourceConnectorId).toBe("grok");
    expect(proposal.content).toContain("## Summary");
    expect(proposal.content).toContain("Built the universal CAESAR harness package.");
    expect(proposal.content).toContain("- All 7 builtin tools share one schema");
    expect(proposal.content).toContain("- Always route memory writes through Brain proposals");

    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toEqual({
      path: proposal.path,
      content: proposal.content,
      sourceAgent: "grok",
    });
  });

  test("rejects path traversal in sessionId and targetDir without calling propose", async () => {
    let called = false;
    const consolidator = new MemoryConsolidator({
      clock: fixedClock,
      propose: () => {
        called = true;
      },
    });

    const badSessionIds = ["../secret", "a/b", "a\\b", ".hidden", "foo..bar", "bad\0id"];
    for (const sessionId of badSessionIds) {
      await expect(
        consolidator.consolidate({
          sessionId,
          sourceConnectorId: "openbot",
          summary: "Attempt traversal",
          facts: [],
          decisions: [],
        }),
      ).rejects.toThrow(ConsolidationError);
    }

    await expect(
      consolidator.consolidate({
        sessionId: "safe-session",
        targetDir: "../escape",
        sourceConnectorId: "openbot",
        summary: "Attempt targetDir traversal",
        facts: [],
        decisions: [],
      }),
    ).rejects.toThrow(ConsolidationError);

    expect(called).toBe(false);
  });
});

describe("SwarmDispatcher", () => {
  test("dispatches parallel tasks across enabled Grok/OpenBot while refusing disabled Hermes", async () => {
    const enabled = new Set(["grok", "openbot"]);
    const registry: SwarmConnectorRegistry = {
      isEnabled: (id) => enabled.has(id),
      getPrimaryConnectorId: () => "grok",
    };

    const executed: Array<{ id: string; connectorId: string }> = [];
    let inFlight = 0;
    let peakInFlight = 0;

    const dispatcher = new SwarmDispatcher({
      registry,
      maxConcurrency: 2,
      runTask: async ({ task, connectorId }) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        executed.push({ id: task.id, connectorId });
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        if (task.id === "t-fail") {
          throw new Error("worker timeout");
        }
        return `${connectorId}:${task.prompt}`;
      },
    });

    const result = await dispatcher.dispatch([
      { id: "t-grok", title: "Analyze", prompt: "check logs", connectorId: "grok" },
      { id: "t-openbot", title: "Draft", prompt: "draft spec", connectorId: "openbot" },
      { id: "t-primary", title: "Default", prompt: "use primary" },
      { id: "t-disabled", title: "Blocked", prompt: "should not run", connectorId: "hermes" },
      { id: "t-fail", title: "Flaky", prompt: "explode", connectorId: "openbot" },
    ]);

    expect(result.status).toBe("partial");
    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(peakInFlight).toBe(2);

    // Disabled connector was NEVER passed to runTask
    expect(executed.some((e) => e.connectorId === "hermes")).toBe(false);

    const byId = new Map(result.tasks.map((t) => [t.id, t]));
    expect(byId.get("t-grok")?.status).toBe("completed");
    expect(byId.get("t-grok")?.output).toBe("grok:check logs");
    expect(byId.get("t-openbot")?.status).toBe("completed");
    expect(byId.get("t-openbot")?.output).toBe("openbot:draft spec");
    expect(byId.get("t-primary")?.connectorId).toBe("grok");
    expect(byId.get("t-primary")?.status).toBe("completed");
    expect(byId.get("t-disabled")?.status).toBe("refused");
    expect(byId.get("t-disabled")?.error).toBe("connector_disabled");
    expect(byId.get("t-fail")?.status).toBe("failed");
    expect(byId.get("t-fail")?.error).toBe("worker timeout");
  });

  test("returns completed when all tasks succeed and failed when all fail or are refused", async () => {
    const registry: SwarmConnectorRegistry = {
      isEnabled: (id) => id === "ollama",
      getPrimaryConnectorId: () => "ollama",
    };

    const dispatcher = new SwarmDispatcher({
      registry,
      runTask: async ({ task, connectorId }) => `${connectorId} -> ${task.id}`,
    });

    const okRun = await dispatcher.dispatch([
      { id: "a", title: "A", prompt: "p1" },
      { id: "b", title: "B", prompt: "p2", connectorId: "ollama" },
    ]);
    expect(okRun.status).toBe("completed");

    const refusedRun = await dispatcher.dispatch([
      { id: "c", title: "C", prompt: "p3", connectorId: "hermes" },
    ]);
    expect(refusedRun.status).toBe("failed");
    expect(refusedRun.tasks[0]?.error).toBe("connector_disabled");
  });
});

describe("createHarnessApi HTTP surface", () => {
  function setupApi() {
    const proposals: Array<{ path: string; content: string; sourceAgent: string }> = [];
    const tools = createBuiltinCaesarTools({
      listWorkspaces: () => [{ id: "ws-1" }],
      proposeBrain: (p) => {
        proposals.push(p);
        return { accepted: true };
      },
    });
    const verification = new VerificationGate({
      clock: () => new Date("2026-12-08T16:00:00.000Z"),
    });
    const consolidator = new MemoryConsolidator({
      clock: () => new Date("2026-12-08T16:00:00.000Z"),
      propose: (path, content, sourceAgent) => {
        proposals.push({ path, content, sourceAgent });
      },
    });
    const swarm = new SwarmDispatcher({
      registry: {
        isEnabled: (id) => id === "grok" || id === "openbot",
        getPrimaryConnectorId: () => "grok",
      },
      runTask: async ({ task, connectorId }) => `${connectorId}:${task.id}`,
    });

    const api = createHarnessApi({
      tools,
      verification,
      consolidator,
      swarm,
      authorize: (req) => req.headers.get("x-owner-token") === "secret-owner",
    });

    return { api, proposals };
  }

  test("returns null for non-harness routes and 403 owner_only when unauthorized", async () => {
    const { api } = setupApi();

    const unrelated = await api(new Request("http://localhost/api/setup/state"));
    expect(unrelated).toBeNull();

    const unauth = await api(new Request("http://localhost/api/harness/tools"));
    expect(unauth?.status).toBe(403);
    expect(await unauth?.json()).toEqual({ ok: false, error: "owner_only" });
  });

  test("serves tools, tool invoke (with approval enforcement), verify, consolidate, and swarm", async () => {
    const { api, proposals } = setupApi();
    const ownerHeaders = {
      "x-owner-token": "secret-owner",
      "content-type": "application/json",
    };

    // GET /api/harness/tools
    const listRes = await api(
      new Request("http://localhost/api/harness/tools", {
        headers: { "x-owner-token": "secret-owner" },
      }),
    );
    expect(listRes?.status).toBe(200);
    const listBody = (await listRes?.json()) as { ok: boolean; tools: Array<{ id: string }> };
    expect(listBody.ok).toBe(true);
    expect(listBody.tools.length).toBe(7);

    // POST /api/harness/tools/workspace.list/invoke (read)
    const readRes = await api(
      new Request("http://localhost/api/harness/tools/workspace.list/invoke", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ args: {} }),
      }),
    );
    expect(readRes?.status).toBe(200);
    expect(await readRes?.json()).toEqual({
      ok: true,
      toolId: "workspace.list",
      data: [{ id: "ws-1" }],
    });

    // POST /api/harness/tools/brain.propose/invoke without approval -> 403
    const blockedRes = await api(
      new Request("http://localhost/api/harness/tools/brain.propose/invoke", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          args: { path: "notes/test.md", content: "# Test" },
          approved: false,
        }),
      }),
    );
    expect(blockedRes?.status).toBe(403);
    expect(await blockedRes?.json()).toEqual({
      ok: false,
      error: "approval_required",
      toolId: "brain.propose",
    });

    // POST /api/harness/tools/brain.propose/invoke with approval -> 200
    const approvedRes = await api(
      new Request("http://localhost/api/harness/tools/brain.propose/invoke", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          args: { path: "notes/test.md", content: "# Test" },
          approved: true,
          connectorId: "grok",
        }),
      }),
    );
    expect(approvedRes?.status).toBe(200);

    // POST /api/harness/verify
    const verifyRes = await api(
      new Request("http://localhost/api/harness/verify", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          checks: [
            { id: "c1", label: "Check 1", passed: true, evidence: "", required: true },
          ],
        }),
      }),
    );
    expect(verifyRes?.status).toBe(200);
    const verifyBody = (await verifyRes?.json()) as {
      ok: boolean;
      report: { verdict: string; missingEvidence: string[] };
    };
    expect(verifyBody.report.verdict).toBe("fail");
    expect(verifyBody.report.missingEvidence).toEqual(["c1"]);

    // POST /api/harness/consolidate (valid)
    const consRes = await api(
      new Request("http://localhost/api/harness/consolidate", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          sessionId: "sess-99",
          sourceConnectorId: "openbot",
          summary: "Consolidated session.",
          facts: ["Fact A"],
          decisions: ["Decision B"],
        }),
      }),
    );
    expect(consRes?.status).toBe(200);
    const consBody = (await consRes?.json()) as {
      ok: boolean;
      proposal: { path: string };
    };
    expect(consBody.proposal.path).toBe("consolidation/2026-12-08-sess-99.md");
    expect(proposals.length).toBe(2);

    // POST /api/harness/consolidate (traversal rejected 400)
    const badConsRes = await api(
      new Request("http://localhost/api/harness/consolidate", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          sessionId: "../escape",
          sourceConnectorId: "openbot",
          summary: "Bad",
          facts: [],
          decisions: [],
        }),
      }),
    );
    expect(badConsRes?.status).toBe(400);
    const badConsBody = (await badConsRes?.json()) as { ok: boolean; error: string };
    expect(badConsBody.error).toBe("path_traversal");

    // POST /api/harness/swarm
    const swarmRes = await api(
      new Request("http://localhost/api/harness/swarm", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          tasks: [
            { id: "s1", title: "One", prompt: "do 1", connectorId: "grok" },
            { id: "s2", title: "Two", prompt: "do 2", connectorId: "hermes" },
          ],
        }),
      }),
    );
    expect(swarmRes?.status).toBe(200);
    const swarmBody = (await swarmRes?.json()) as {
      ok: boolean;
      result: { status: string; tasks: Array<{ id: string; status: string; error?: string }> };
    };
    expect(swarmBody.result.status).toBe("partial");
    expect(swarmBody.result.tasks[0]?.status).toBe("completed");
    expect(swarmBody.result.tasks[1]?.status).toBe("refused");
    expect(swarmBody.result.tasks[1]?.error).toBe("connector_disabled");
  });
});
