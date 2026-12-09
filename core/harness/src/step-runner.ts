import { randomUUID } from "node:crypto";
import type { MemoryConsolidator } from "./consolidation.ts";
import type { ConsolidationProposal } from "./types.ts";

export type PlanStepStatus = "pending" | "running" | "done" | "failed";

export interface PlanStep {
  id: string;
  index: number;
  title: string;
  prompt: string;
  connectorId?: string;
  status: PlanStepStatus;
  sessionId: string | null;
  checkpointPath: string | null;
  summary: string | null;
  error: string | null;
  tokensUsed: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SteppedPlan {
  id: string;
  title: string;
  status: "pending" | "running" | "completed" | "failed";
  currentStepIndex: number;
  steps: PlanStep[];
  lastCheckpointSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSteppedPlanInput {
  title: string;
  steps: Array<{ title: string; prompt: string; connectorId?: string }>;
}

export interface StepExecutionResult {
  ok: boolean;
  summary: string;
  facts?: string[];
  decisions?: string[];
  tokensUsed?: number;
  error?: string;
}

export interface PlanStepRunnerDeps {
  consolidator: MemoryConsolidator;
  resolveConnectorId: (requested?: string) => string | null;
  createFreshSession: (input: { connectorId: string; title: string; handoffContext: string }) => Promise<{ sessionId: string }>;
  closeSession?: (sessionId: string) => Promise<void>;
  executeStep: (input: {
    planId: string;
    step: PlanStep;
    connectorId: string;
    sessionId: string;
    handoffContext: string;
  }) => Promise<StepExecutionResult>;
  clock?: () => Date;
}

export interface RunNextStepOutcome {
  plan: SteppedPlan;
  step: PlanStep | null;
  checkpoint: ConsolidationProposal | null;
  rotatedSession: boolean;
}

/**
 * Executes a multi-step plan with strict per-step session rotation:
 * each sub-step runs in a brand-new session seeded only with the compact
 * checkpoint from the prior step, then consolidates its outcome into Brain
 * before closing the session — preventing context bloat and wasted tokens.
 */
export class PlanStepRunner {
  private readonly plans = new Map<string, SteppedPlan>();
  private readonly clock: () => Date;

  constructor(private readonly deps: PlanStepRunnerDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

  createPlan(input: CreateSteppedPlanInput): SteppedPlan {
    const title = input.title.trim();
    if (!title) throw new Error("empty_plan_title");
    if (!Array.isArray(input.steps) || input.steps.length === 0) {
      throw new Error("empty_plan_steps");
    }
    const now = this.clock().toISOString();
    const plan: SteppedPlan = {
      id: `plan-${randomUUID().slice(0, 8)}`,
      title,
      status: "pending",
      currentStepIndex: 0,
      lastCheckpointSummary: "",
      createdAt: now,
      updatedAt: now,
      steps: input.steps.map((s, idx) => {
        const stepTitle = s.title.trim();
        const prompt = s.prompt.trim();
        if (!stepTitle || !prompt) throw new Error("invalid_plan_step");
        return {
          id: `step-${idx + 1}`,
          index: idx,
          title: stepTitle,
          prompt,
          ...(s.connectorId?.trim() ? { connectorId: s.connectorId.trim() } : {}),
          status: "pending",
          sessionId: null,
          checkpointPath: null,
          summary: null,
          error: null,
          tokensUsed: 0,
          startedAt: null,
          finishedAt: null,
        };
      }),
    };
    this.plans.set(plan.id, plan);
    return structuredClone(plan);
  }

  listPlans(): SteppedPlan[] {
    return [...this.plans.values()].map((p) => structuredClone(p));
  }

  getPlan(planId: string): SteppedPlan | null {
    const p = this.plans.get(planId);
    return p ? structuredClone(p) : null;
  }

  async runNextStep(planId: string): Promise<RunNextStepOutcome> {
    const plan = this.plans.get(planId);
    if (!plan) throw new Error("plan_not_found");

    const step = plan.steps.find((s) => s.status === "pending");
    if (!step) {
      return { plan: structuredClone(plan), step: null, checkpoint: null, rotatedSession: false };
    }

    const connectorId = this.deps.resolveConnectorId(step.connectorId);
    if (!connectorId) {
      throw new Error("no_enabled_connector");
    }

    const handoffContext = plan.lastCheckpointSummary
      ? `Previous step checkpoint:\n${plan.lastCheckpointSummary}`
      : `Starting plan "${plan.title}" (step 1 of ${plan.steps.length}).`;

    // Always allocate a fresh session for this sub-step so prior conversation bloat is discarded.
    const { sessionId } = await this.deps.createFreshSession({
      connectorId,
      title: `${plan.title} · ${step.index + 1}/${plan.steps.length}: ${step.title}`,
      handoffContext,
    });

    plan.status = "running";
    plan.currentStepIndex = step.index;
    step.status = "running";
    step.sessionId = sessionId;
    step.startedAt = this.clock().toISOString();
    plan.updatedAt = step.startedAt;

    let checkpoint: ConsolidationProposal | null = null;
    try {
      const result = await this.deps.executeStep({
        planId: plan.id,
        step: structuredClone(step),
        connectorId,
        sessionId,
        handoffContext,
      });

      step.tokensUsed = typeof result.tokensUsed === "number" && Number.isFinite(result.tokensUsed)
        ? Math.max(0, Math.round(result.tokensUsed))
        : 0;
      step.finishedAt = this.clock().toISOString();

      if (result.ok) {
        step.status = "done";
        step.summary = result.summary.trim() || `Completed ${step.title}`;
        step.error = null;

        // Persist compact memory checkpoint to Brain before rotating session.
        checkpoint = await this.deps.consolidator.consolidate({
          sessionId: `${plan.id}-${step.id}`,
          sourceConnectorId: connectorId,
          summary: `${plan.title} — Step ${step.index + 1}/${plan.steps.length} (${step.title}): ${step.summary}`,
          facts: result.facts ?? [],
          decisions: result.decisions ?? [],
        });
        step.checkpointPath = checkpoint.path;
        plan.lastCheckpointSummary = [
          `Step ${step.index + 1}/${plan.steps.length} (${step.title}): ${step.summary}`,
          ...(result.decisions?.length ? [`Decisions: ${result.decisions.join("; ")}`] : []),
          `Checkpoint: ${checkpoint.path}`,
        ].join("\n");

        const remaining = plan.steps.some((s) => s.status === "pending");
        plan.status = remaining ? "pending" : "completed";
        plan.currentStepIndex = remaining ? step.index + 1 : step.index;
      } else {
        step.status = "failed";
        step.error = result.error ?? "step_failed";
        step.summary = result.summary || null;
        plan.status = "failed";
      }
      plan.updatedAt = step.finishedAt;
    } finally {
      if (this.deps.closeSession) {
        await this.deps.closeSession(sessionId).catch(() => {});
      }
    }

    return {
      plan: structuredClone(plan),
      step: structuredClone(step),
      checkpoint,
      rotatedSession: true,
    };
  }
}
