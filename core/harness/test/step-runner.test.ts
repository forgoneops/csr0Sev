import { describe, expect, test } from "bun:test";
import { MemoryConsolidator } from "../src/consolidation.ts";
import { PlanStepRunner } from "../src/step-runner.ts";

describe("PlanStepRunner (per-step checkpoint + fresh session rotation)", () => {
  test("runs each sub-step in a fresh session, saves a Brain checkpoint, and passes only compact handoff", async () => {
    const proposals: Array<{ path: string; content: string; source: string }> = [];
    const consolidator = new MemoryConsolidator({
      propose: async (path, content, source) => {
        proposals.push({ path, content, source });
      },
      clock: () => new Date("2026-12-08T20:00:00.000Z"),
    });

    let seq = 0;
    const createdSessions: Array<{ sessionId: string; handoffContext: string }> = [];
    const closedSessions: string[] = [];

    const runner = new PlanStepRunner({
      consolidator,
      resolveConnectorId: (req) => req ?? "grok",
      createFreshSession: async ({ handoffContext }) => {
        seq += 1;
        const sessionId = `fresh-session-${seq}`;
        createdSessions.push({ sessionId, handoffContext });
        return { sessionId };
      },
      closeSession: async (sessionId) => {
        closedSessions.push(sessionId);
      },
      executeStep: async ({ step }) => ({
        ok: true,
        summary: `Finished ${step.title}`,
        facts: [`Artifact for ${step.id}`],
        decisions: [`Locked ${step.id}`],
        tokensUsed: 420,
      }),
      clock: () => new Date("2026-12-08T20:01:00.000Z"),
    });

    const plan = runner.createPlan({
      title: "Build release",
      steps: [
        { title: "Audit core", prompt: "Audit core packages" },
        { title: "Package native", prompt: "Build native binary", connectorId: "codex" },
      ],
    });

    const out1 = await runner.runNextStep(plan.id);
    expect(out1.rotatedSession).toBe(true);
    expect(out1.step?.status).toBe("done");
    expect(out1.step?.sessionId).toBe("fresh-session-1");
    expect(out1.checkpoint?.path).toContain(plan.id);
    expect(closedSessions).toEqual(["fresh-session-1"]);

    const out2 = await runner.runNextStep(plan.id);
    expect(out2.rotatedSession).toBe(true);
    expect(out2.step?.status).toBe("done");
    expect(out2.step?.sessionId).toBe("fresh-session-2");
    expect(out2.plan.status).toBe("completed");
    expect(closedSessions).toEqual(["fresh-session-1", "fresh-session-2"]);
    expect(proposals).toHaveLength(2);
    expect(createdSessions[1]?.handoffContext).toContain("Finished Audit core");
    expect(createdSessions[1]?.handoffContext).toContain("Locked step-1");
  });
});
