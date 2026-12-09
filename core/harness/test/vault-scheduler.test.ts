import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AutomationScheduler,
  CaesarToolRegistry,
  MemoryConsolidator,
  SkillVault,
  SwarmDispatcher,
  VerificationGate,
  createHarnessApi,
  type SchedulerConnectorRegistry,
  type SkillEntry,
} from "../src/index.ts";

function makeSkill(overrides: Partial<SkillEntry> & { id: string }): SkillEntry {
  return {
    title: `Skill ${overrides.id}`,
    group: "code-build",
    tags: ["typescript", "build"],
    trigger: "build project",
    risk: "read",
    tokenCost: 450,
    body: `FULL BODY SECRET CONTENT FOR ${overrides.id}`,
    ...overrides,
  };
}

describe("SkillVault", () => {
  test("registers, lists by group, unregisters, and never leaks bodies in getGroupIndex()", () => {
    const vault = new SkillVault();

    vault.register(
      makeSkill({
        id: "ts-refactor",
        title: "TypeScript Refactor",
        group: "code-build",
        tags: ["typescript", "refactor"],
        trigger: "refactor typescript",
        risk: "write",
        tokenCost: 600,
        body: "TOP-SECRET-FULL-INSTRUCTIONS-TS",
      }),
    );

    vault.register(
      makeSkill({
        id: "sec-audit",
        title: "Security Audit",
        group: "security-audit",
        tags: ["security", "audit", "permissions"],
        trigger: "audit security",
        risk: "read",
        tokenCost: 500,
        body: "TOP-SECRET-FULL-INSTRUCTIONS-SEC",
      }),
    );

    expect(vault.listByGroup().length).toBe(2);
    expect(vault.listByGroup("security-audit").map((s) => s.id)).toEqual(["sec-audit"]);

    const index = vault.getGroupIndex();
    expect(index).toEqual([
      {
        group: "code-build",
        count: 1,
        skills: [
          {
            id: "ts-refactor",
            title: "TypeScript Refactor",
            trigger: "refactor typescript",
            risk: "write",
            tokenCost: 600,
          },
        ],
      },
      {
        group: "security-audit",
        count: 1,
        skills: [
          {
            id: "sec-audit",
            title: "Security Audit",
            trigger: "audit security",
            risk: "read",
            tokenCost: 500,
          },
        ],
      },
    ]);

    const serialized = JSON.stringify(index);
    expect(serialized).not.toContain("TOP-SECRET-FULL-INSTRUCTIONS");
    expect(serialized).not.toContain('"body"');

    expect(vault.unregister("sec-audit")).toBe(true);
    expect(vault.listByGroup("security-audit")).toEqual([]);
  });

  test("routes on demand with maxResults cap (default 2, hard max 3), group filter, and tokenBudget", () => {
    const vault = new SkillVault();

    vault.register(
      makeSkill({
        id: "build-fast",
        title: "Fast Build",
        group: "code-build",
        tags: ["deploy", "build", "ci"],
        trigger: "deploy build",
        tokenCost: 500,
      }),
    );
    vault.register(
      makeSkill({
        id: "build-lint",
        title: "Lint Build",
        group: "code-build",
        tags: ["build", "lint"],
        trigger: "lint build",
        tokenCost: 600,
      }),
    );
    vault.register(
      makeSkill({
        id: "build-heavy",
        title: "Heavy Build",
        group: "code-build",
        tags: ["build", "bundle"],
        trigger: "bundle build",
        tokenCost: 1500,
      }),
    );
    vault.register(
      makeSkill({
        id: "build-extra",
        title: "Extra Build",
        group: "code-build",
        tags: ["build"],
        trigger: "extra build",
        tokenCost: 300,
      }),
    );
    vault.register(
      makeSkill({
        id: "ops-deploy",
        title: "Ops Deploy",
        group: "ops-deploy",
        tags: ["deploy", "build"],
        trigger: "deploy build",
        tokenCost: 400,
      }),
    );

    // Default maxResults = 2 and default tokenBudget = 2000
    const defaultRes = vault.route("deploy build lint");
    expect(defaultRes.matched.length).toBeLessThanOrEqual(2);
    expect(defaultRes.totalTokens).toBeLessThanOrEqual(2000);

    // Hard cap maxResults = 3 even when caller asks for 10
    const cappedRes = vault.route("deploy build lint extra", {
      group: "code-build",
      maxResults: 10,
      tokenBudget: 5000,
    });
    expect(cappedRes.matched.length).toBe(3);
    expect(cappedRes.matched.every((s) => s.group === "code-build")).toBe(true);

    // Tight tokenBudget skips heavy skill and picks smaller ones within budget
    const budgetRes = vault.route("build bundle extra", {
      group: "code-build",
      maxResults: 3,
      tokenBudget: 950,
    });
    expect(budgetRes.totalTokens).toBeLessThanOrEqual(950);
    expect(budgetRes.matched.some((s) => s.id === "build-heavy")).toBe(false);
    expect(budgetRes.matched.length).toBeGreaterThanOrEqual(1);
  });

  test("prevents repeat-load loops in the same session and supports resetSession()", () => {
    const vault = new SkillVault();

    vault.register(
      makeSkill({
        id: "ui-layout",
        title: "UI Layout",
        group: "ui-design",
        tags: ["layout", "grid", "css"],
        trigger: "design layout",
        tokenCost: 400,
      }),
    );
    vault.register(
      makeSkill({
        id: "ui-tokens",
        title: "UI Tokens",
        group: "ui-design",
        tags: ["tokens", "layout", "theme"],
        trigger: "theme tokens",
        tokenCost: 350,
      }),
    );

    const first = vault.route("design layout tokens", { sessionId: "sess-1", maxResults: 2 });
    expect(first.matched.map((s) => s.id)).toEqual(["ui-layout", "ui-tokens"]);
    expect(first.skippedAlreadyLoaded).toEqual([]);
    expect(first.totalTokens).toBe(750);

    // Repeat call in same session skips both already-loaded skills
    const second = vault.route("design layout tokens", { sessionId: "sess-1", maxResults: 2 });
    expect(second.matched).toEqual([]);
    expect(second.skippedAlreadyLoaded).toEqual(["ui-layout", "ui-tokens"]);
    expect(second.totalTokens).toBe(0);

    // Different session can load them freshly
    const otherSession = vault.route("design layout tokens", { sessionId: "sess-2" });
    expect(otherSession.matched.length).toBe(2);
    expect(otherSession.skippedAlreadyLoaded).toEqual([]);

    // After resetSession, sess-1 can load again
    expect(vault.resetSession("sess-1")).toBe(true);
    const afterReset = vault.route("design layout tokens", { sessionId: "sess-1" });
    expect(afterReset.matched.map((s) => s.id)).toEqual(["ui-layout", "ui-tokens"]);
    expect(afterReset.skippedAlreadyLoaded).toEqual([]);
  });
});

describe("AutomationScheduler", () => {
  test("supports CRUD, atomic 0o600 JSON persistence, disabled connector refusal, and tick()", async () => {
    const dir = await mkdtemp(join(tmpdir(), "caesar-scheduler-"));
    const filePath = join(dir, "jobs.json");

    try {
      let nowMs = Date.parse("2026-12-08T10:00:00.000Z");
      const clock = () => new Date(nowMs);

      const enabledSet = new Set<string>(["engine-primary"]);
      const connectors: SchedulerConnectorRegistry = {
        isEnabled: (id) => enabledSet.has(id),
        getPrimaryConnectorId: () => (enabledSet.has("engine-primary") ? "engine-primary" : null),
      };

      const executed: Array<{ jobId: string; connectorId: string }> = [];
      const scheduler = new AutomationScheduler({
        filePath,
        connectors,
        clock,
        runner: async (job, connectorId) => {
          executed.push({ jobId: job.id, connectorId });
          nowMs += 25;
          return { ok: true, summary: `Ran ${job.name} via ${connectorId}` };
        },
      });

      await scheduler.load();
      expect(scheduler.listJobs()).toEqual([]);

      // Create two jobs: one using primary connector, one pinned to a disabled connector
      const jobA = await scheduler.createJob({
        id: "daily-brief",
        name: "Daily Brief",
        schedule: "every 1h",
        intervalMs: 3_600_000,
        prompt: "Summarize workspace status.",
        budgetTokens: 1500,
      });
      expect(jobA.lastStatus).toBe("idle");
      expect(jobA.connectorId).toBeNull();

      const jobB = await scheduler.createJob({
        id: "disabled-target",
        name: "Disabled Target",
        schedule: "every 30m",
        intervalMs: 1_800_000,
        prompt: "Run on offline engine.",
        connectorId: "engine-offline",
      });

      // Verify 0o600 permissions on POSIX
      if (process.platform !== "win32") {
        const st = await stat(filePath);
        expect(st.mode & 0o777).toBe(0o600);
      }

      // runJobNow refuses disabled connector
      const skippedRun = await scheduler.runJobNow(jobB.id);
      expect(skippedRun.status).toBe("skipped_disabled");
      expect(skippedRun.connectorId).toBe("engine-offline");
      expect(scheduler.getJob(jobB.id)?.lastStatus).toBe("skipped_disabled");
      expect(executed.length).toBe(0);

      // Update jobB to disabled so tick() skips it
      const updatedB = await scheduler.updateJob(jobB.id, { enabled: false });
      expect(updatedB.enabled).toBe(false);

      // tick() fires due jobA (never run yet), skips disabled jobB
      const tick1 = await scheduler.tick();
      expect(tick1.length).toBe(1);
      expect(tick1[0]?.jobId).toBe("daily-brief");
      expect(tick1[0]?.status).toBe("ok");
      expect(tick1[0]?.connectorId).toBe("engine-primary");
      expect(tick1[0]?.durationMs).toBe(25);
      expect(scheduler.getJob("daily-brief")?.lastStatus).toBe("ok");

      // tick() 10 minutes later: not due yet
      nowMs += 600_000;
      const tick2 = await scheduler.tick();
      expect(tick2).toEqual([]);

      // tick() after full interval: due again
      nowMs += 3_600_000;
      const tick3 = await scheduler.tick();
      expect(tick3.length).toBe(1);
      expect(tick3[0]?.jobId).toBe("daily-brief");
      expect(scheduler.listRuns("daily-brief").length).toBe(2);

      // Reload from disk into a fresh instance
      const reloaded = new AutomationScheduler({ filePath, connectors, clock });
      await reloaded.load();
      expect(reloaded.listJobs().length).toBe(2);
      expect(reloaded.getJob("daily-brief")?.lastStatus).toBe("ok");
      expect(reloaded.listRuns("daily-brief").length).toBe(2);
      expect(reloaded.listRuns("disabled-target").length).toBe(1);

      // Delete job
      expect(await reloaded.deleteJob("disabled-target")).toBe(true);
      expect(await reloaded.deleteJob("disabled-target")).toBe(false);
      expect(reloaded.listJobs().map((j) => j.id)).toEqual(["daily-brief"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Harness HTTP API: vault & scheduler routes", () => {
  function setup() {
    const vault = new SkillVault();
    const connectors: SchedulerConnectorRegistry = {
      isEnabled: (id) => id === "engine-primary",
      getPrimaryConnectorId: () => "engine-primary",
    };
    const scheduler = new AutomationScheduler({
      connectors,
      runner: async (job, connectorId) => ({
        ok: true,
        summary: `Executed ${job.id} on ${connectorId}`,
      }),
    });

    const api = createHarnessApi({
      tools: new CaesarToolRegistry(),
      verification: new VerificationGate(),
      consolidator: new MemoryConsolidator({ propose: () => {} }),
      swarm: new SwarmDispatcher({
        registry: connectors,
        runTask: () => "ok",
      }),
      vault,
      scheduler,
      authorize: (req) => req.headers.get("x-owner-token") === "owner-secret",
    });

    return { api, vault, scheduler };
  }

  test("rejects non-owner / agent requests with 403 on all vault and jobs routes", async () => {
    const { api } = setup();
    const agentHeaders = {
      "x-agent-token": "agent-only",
      "content-type": "application/json",
    };

    const requests = [
      new Request("http://localhost/api/harness/vault/groups", { headers: agentHeaders }),
      new Request("http://localhost/api/harness/vault/register", {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify({}),
      }),
      new Request("http://localhost/api/harness/vault/route", {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify({ intent: "build" }),
      }),
      new Request("http://localhost/api/harness/jobs", { headers: agentHeaders }),
      new Request("http://localhost/api/harness/jobs", {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify({}),
      }),
      new Request("http://localhost/api/harness/jobs/job-1", {
        method: "PATCH",
        headers: agentHeaders,
        body: JSON.stringify({ enabled: false }),
      }),
      new Request("http://localhost/api/harness/jobs/job-1", {
        method: "DELETE",
        headers: agentHeaders,
      }),
      new Request("http://localhost/api/harness/jobs/job-1/run", {
        method: "POST",
        headers: agentHeaders,
      }),
      new Request("http://localhost/api/harness/jobs/job-1/runs", { headers: agentHeaders }),
    ];

    for (const req of requests) {
      const res = await api(req);
      expect(res?.status).toBe(403);
      expect(await res?.json()).toEqual({ ok: false, error: "owner_only" });
    }
  });

  test("serves owner vault and scheduler CRUD + execution endpoints", async () => {
    const { api } = setup();
    const ownerHeaders = {
      "x-owner-token": "owner-secret",
      "content-type": "application/json",
    };

    // Register skill
    const regRes = await api(
      new Request("http://localhost/api/harness/vault/register", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          id: "ops-health",
          title: "Ops Health Check",
          group: "ops-deploy",
          tags: ["health", "deploy"],
          trigger: "check deployment health",
          risk: "read",
          tokenCost: 300,
          body: "PRIVATE SKILL BODY TEXT",
        }),
      }),
    );
    expect(regRes?.status).toBe(200);

    // Compact group index has no body
    const groupsRes = await api(
      new Request("http://localhost/api/harness/vault/groups", {
        headers: { "x-owner-token": "owner-secret" },
      }),
    );
    expect(groupsRes?.status).toBe(200);
    const groupsText = await groupsRes!.text();
    expect(groupsText).not.toContain("PRIVATE SKILL BODY TEXT");
    const groupsJson = JSON.parse(groupsText) as {
      ok: boolean;
      groups: Array<{ group: string; count: number }>;
    };
    expect(groupsJson.ok).toBe(true);
    expect(groupsJson.groups[0]?.group).toBe("ops-deploy");

    // Route on demand + loop prevention
    const route1 = await api(
      new Request("http://localhost/api/harness/vault/route", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ intent: "check deployment health", sessionId: "http-sess" }),
      }),
    );
    expect(route1?.status).toBe(200);
    const route1Body = (await route1?.json()) as {
      ok: boolean;
      matched: SkillEntry[];
      skippedAlreadyLoaded: string[];
      totalTokens: number;
    };
    expect(route1Body.matched.map((s) => s.id)).toEqual(["ops-health"]);
    expect(route1Body.totalTokens).toBe(300);

    const route2 = await api(
      new Request("http://localhost/api/harness/vault/route", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ intent: "check deployment health", sessionId: "http-sess" }),
      }),
    );
    const route2Body = (await route2?.json()) as {
      matched: SkillEntry[];
      skippedAlreadyLoaded: string[];
    };
    expect(route2Body.matched).toEqual([]);
    expect(route2Body.skippedAlreadyLoaded).toEqual(["ops-health"]);

    // Create job
    const createJobRes = await api(
      new Request("http://localhost/api/harness/jobs", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          id: "nightly-audit",
          name: "Nightly Audit",
          schedule: "daily 02:00",
          intervalMs: 86_400_000,
          prompt: "Run security audit.",
          budgetTokens: 2000,
        }),
      }),
    );
    expect(createJobRes?.status).toBe(201);

    // List jobs
    const listJobsRes = await api(
      new Request("http://localhost/api/harness/jobs", {
        headers: { "x-owner-token": "owner-secret" },
      }),
    );
    expect(listJobsRes?.status).toBe(200);
    const listJobsBody = (await listJobsRes?.json()) as { jobs: Array<{ id: string }> };
    expect(listJobsBody.jobs.map((j) => j.id)).toEqual(["nightly-audit"]);

    // Patch job
    const patchRes = await api(
      new Request("http://localhost/api/harness/jobs/nightly-audit", {
        method: "PATCH",
        headers: ownerHeaders,
        body: JSON.stringify({ name: "Nightly Audit v2", enabled: true }),
      }),
    );
    expect(patchRes?.status).toBe(200);
    const patchBody = (await patchRes?.json()) as { job: { name: string } };
    expect(patchBody.job.name).toBe("Nightly Audit v2");

    // Run job now
    const runRes = await api(
      new Request("http://localhost/api/harness/jobs/nightly-audit/run", {
        method: "POST",
        headers: { "x-owner-token": "owner-secret" },
      }),
    );
    expect(runRes?.status).toBe(200);
    const runBody = (await runRes?.json()) as { run: { status: string; connectorId: string } };
    expect(runBody.run.status).toBe("ok");
    expect(runBody.run.connectorId).toBe("engine-primary");

    // List runs for job
    const runsRes = await api(
      new Request("http://localhost/api/harness/jobs/nightly-audit/runs", {
        headers: { "x-owner-token": "owner-secret" },
      }),
    );
    expect(runsRes?.status).toBe(200);
    const runsBody = (await runsRes?.json()) as { runs: Array<{ jobId: string }> };
    expect(runsBody.runs.length).toBe(1);
    expect(runsBody.runs[0]?.jobId).toBe("nightly-audit");

    // Delete job
    const delRes = await api(
      new Request("http://localhost/api/harness/jobs/nightly-audit", {
        method: "DELETE",
        headers: { "x-owner-token": "owner-secret" },
      }),
    );
    expect(delRes?.status).toBe(200);

    // Deleting again returns 404
    const delAgainRes = await api(
      new Request("http://localhost/api/harness/jobs/nightly-audit", {
        method: "DELETE",
        headers: { "x-owner-token": "owner-secret" },
      }),
    );
    expect(delAgainRes?.status).toBe(404);
  });
});
