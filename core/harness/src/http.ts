// Owner-only universal harness HTTP surface: /api/harness/{tools,verify,consolidate,swarm,vault,jobs}.
import { ConsolidationError, type MemoryConsolidator } from "./consolidation.ts";
import {
  SchedulerError,
  type AutomationScheduler,
  type CreateJobInput,
  type UpdateJobPatch,
} from "./scheduler.ts";
import {
  SkillVaultError,
  isSkillGroup,
  type SkillEntry,
  type SkillVault,
} from "./skill-vault.ts";
import type { SwarmDispatcher } from "./swarm.ts";
import type { CaesarToolRegistry } from "./tools.ts";
import type { ConsolidationInput, SwarmTask, ToolRisk, VerificationCheck } from "./types.ts";
import type { VerificationGate } from "./verification.ts";

export interface HarnessApiDeps {
  tools: CaesarToolRegistry;
  verification: VerificationGate;
  consolidator: MemoryConsolidator;
  swarm: SwarmDispatcher;
  vault?: SkillVault;
  scheduler?: AutomationScheduler;
  authorize: (request: Request) => boolean | Promise<boolean>;
}

const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
const MAX_BODY_BYTES = 128 * 1024;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: HEADERS });

const fail = (status: number, error: string, extra?: Record<string, unknown>) =>
  json({ ok: false, error, ...(extra ?? {}) }, status);

async function parseJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "")) {
    return null;
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function createHarnessApi(deps: HarnessApiDeps) {
  return async function harnessApi(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/harness/")) return null;
    if (!(await deps.authorize(request))) return fail(403, "owner_only");

    const subpath = url.pathname.slice("/api/harness".length);

    try {
      if (request.method === "GET" && subpath === "/tools") {
        return json({ ok: true, tools: deps.tools.list() });
      }

      const invokeMatch =
        request.method === "POST" ? /^\/tools\/([^/]+)\/invoke$/.exec(subpath) : null;
      if (invokeMatch) {
        let toolId: string;
        try {
          toolId = decodeURIComponent(invokeMatch[1]!);
        } catch {
          return fail(400, "invalid_tool_id");
        }
        const body = await parseJsonBody(request);
        if (!body) return fail(400, "invalid_request");

        const rawArgs = body.args;
        if (
          rawArgs !== undefined &&
          (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs))
        ) {
          return fail(400, "invalid_args");
        }

        const result = await deps.tools.invoke(
          toolId,
          (rawArgs as Record<string, unknown> | undefined) ?? {},
          {
            approved: body.approved === true,
            connectorId: typeof body.connectorId === "string" ? body.connectorId : undefined,
            sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
          },
        );

        if (!result.ok) {
          const status =
            result.error === "tool_not_found"
              ? 404
              : result.error === "approval_required"
                ? 403
                : 500;
          return json(result, status);
        }
        return json(result, 200);
      }

      if (request.method === "POST" && subpath === "/verify") {
        const body = await parseJsonBody(request);
        if (!body || !Array.isArray(body.checks)) {
          return fail(400, "invalid_request");
        }
        const report = deps.verification.evaluate(body.checks as VerificationCheck[]);
        return json({ ok: true, report });
      }

      if (request.method === "POST" && subpath === "/consolidate") {
        const body = await parseJsonBody(request);
        if (
          !body ||
          typeof body.sessionId !== "string" ||
          typeof body.sourceConnectorId !== "string" ||
          typeof body.summary !== "string" ||
          !Array.isArray(body.facts) ||
          !Array.isArray(body.decisions)
        ) {
          return fail(400, "invalid_request");
        }
        const input: ConsolidationInput = {
          sessionId: body.sessionId,
          sourceConnectorId: body.sourceConnectorId,
          summary: body.summary,
          facts: body.facts.filter((f): f is string => typeof f === "string"),
          decisions: body.decisions.filter((d): d is string => typeof d === "string"),
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.targetDir === "string" ? { targetDir: body.targetDir } : {}),
        };
        const proposal = await deps.consolidator.consolidate(input);
        return json({ ok: true, proposal });
      }

      if (request.method === "POST" && subpath === "/swarm") {
        const body = await parseJsonBody(request);
        if (!body || !Array.isArray(body.tasks)) {
          return fail(400, "invalid_request");
        }
        const tasks: SwarmTask[] = [];
        for (const item of body.tasks) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            return fail(400, "invalid_task");
          }
          const rec = item as Record<string, unknown>;
          if (
            typeof rec.id !== "string" ||
            !rec.id.trim() ||
            typeof rec.title !== "string" ||
            !rec.title.trim() ||
            typeof rec.prompt !== "string" ||
            !rec.prompt.trim()
          ) {
            return fail(400, "invalid_task");
          }
          tasks.push({
            id: rec.id.trim(),
            title: rec.title.trim(),
            prompt: rec.prompt.trim(),
            ...(typeof rec.connectorId === "string" ? { connectorId: rec.connectorId } : {}),
            ...(typeof rec.category === "string" ? { category: rec.category } : {}),
          });
        }
        const maxConcurrency =
          typeof body.maxConcurrency === "number" &&
          Number.isFinite(body.maxConcurrency) &&
          body.maxConcurrency >= 1
            ? Math.floor(body.maxConcurrency)
            : undefined;
        const result = await deps.swarm.dispatch(tasks, { maxConcurrency });
        return json({ ok: true, result });
      }

      if (request.method === "GET" && subpath === "/vault/groups") {
        if (!deps.vault) return fail(503, "vault_unavailable");
        return json({ ok: true, groups: deps.vault.getGroupIndex() });
      }

      if (request.method === "POST" && subpath === "/vault/register") {
        if (!deps.vault) return fail(503, "vault_unavailable");
        const body = await parseJsonBody(request);
        if (!body) return fail(400, "invalid_request");
        const entry: SkillEntry = {
          id: typeof body.id === "string" ? body.id : "",
          title: typeof body.title === "string" ? body.title : "",
          group: body.group as SkillEntry["group"],
          tags: Array.isArray(body.tags)
            ? body.tags.filter((t): t is string => typeof t === "string")
            : [],
          trigger: typeof body.trigger === "string" ? body.trigger : "",
          risk: body.risk as ToolRisk,
          tokenCost: typeof body.tokenCost === "number" ? body.tokenCost : Number.NaN,
          body: typeof body.body === "string" ? body.body : (body.body as string),
          ...(typeof body.source === "string" ? { source: body.source } : {}),
        };
        const skill = deps.vault.register(entry);
        return json({ ok: true, skill });
      }

      if (request.method === "POST" && subpath === "/vault/route") {
        if (!deps.vault) return fail(503, "vault_unavailable");
        const body = await parseJsonBody(request);
        if (!body || typeof body.intent !== "string") {
          return fail(400, "invalid_request");
        }
        if (body.group !== undefined && !isSkillGroup(body.group)) {
          return fail(400, "invalid_skill_group");
        }
        const result = deps.vault.route(body.intent, {
          ...(typeof body.sessionId === "string" ? { sessionId: body.sessionId } : {}),
          ...(body.group !== undefined ? { group: body.group } : {}),
          ...(typeof body.maxResults === "number" ? { maxResults: body.maxResults } : {}),
          ...(typeof body.tokenBudget === "number" ? { tokenBudget: body.tokenBudget } : {}),
        });
        return json({ ok: true, ...result });
      }

      if (request.method === "GET" && subpath === "/jobs") {
        if (!deps.scheduler) return fail(503, "scheduler_unavailable");
        return json({ ok: true, jobs: deps.scheduler.listJobs() });
      }

      if (request.method === "POST" && subpath === "/jobs") {
        if (!deps.scheduler) return fail(503, "scheduler_unavailable");
        const body = await parseJsonBody(request);
        if (!body) return fail(400, "invalid_request");
        const input: CreateJobInput = {
          ...(typeof body.id === "string" ? { id: body.id } : {}),
          name: typeof body.name === "string" ? body.name : "",
          schedule: typeof body.schedule === "string" ? body.schedule : "",
          intervalMs: typeof body.intervalMs === "number" ? body.intervalMs : Number.NaN,
          prompt: typeof body.prompt === "string" ? body.prompt : "",
          ...(body.connectorId !== undefined
            ? { connectorId: body.connectorId as string | null }
            : {}),
          ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          ...(typeof body.budgetTokens === "number" ? { budgetTokens: body.budgetTokens } : {}),
        };
        const job = await deps.scheduler.createJob(input);
        return json({ ok: true, job }, 201);
      }

      const jobRunMatch =
        request.method === "POST" ? /^\/jobs\/([^/]+)\/run$/.exec(subpath) : null;
      if (jobRunMatch) {
        if (!deps.scheduler) return fail(503, "scheduler_unavailable");
        let jobId: string;
        try {
          jobId = decodeURIComponent(jobRunMatch[1]!);
        } catch {
          return fail(400, "invalid_job_id");
        }
        const run = await deps.scheduler.runJobNow(jobId);
        return json({ ok: true, run });
      }

      const jobRunsMatch =
        request.method === "GET" ? /^\/jobs\/([^/]+)\/runs$/.exec(subpath) : null;
      if (jobRunsMatch) {
        if (!deps.scheduler) return fail(503, "scheduler_unavailable");
        let jobId: string;
        try {
          jobId = decodeURIComponent(jobRunsMatch[1]!);
        } catch {
          return fail(400, "invalid_job_id");
        }
        return json({ ok: true, runs: deps.scheduler.listRuns(jobId) });
      }

      const jobItemMatch =
        request.method === "PATCH" || request.method === "DELETE"
          ? /^\/jobs\/([^/]+)$/.exec(subpath)
          : null;
      if (jobItemMatch) {
        if (!deps.scheduler) return fail(503, "scheduler_unavailable");
        let jobId: string;
        try {
          jobId = decodeURIComponent(jobItemMatch[1]!);
        } catch {
          return fail(400, "invalid_job_id");
        }

        if (request.method === "DELETE") {
          const deleted = await deps.scheduler.deleteJob(jobId);
          if (!deleted) return fail(404, "job_not_found");
          return json({ ok: true, deleted: true });
        }

        const body = await parseJsonBody(request);
        if (!body) return fail(400, "invalid_request");
        const patch: UpdateJobPatch = {
          ...(body.name !== undefined ? { name: body.name as string } : {}),
          ...(body.schedule !== undefined ? { schedule: body.schedule as string } : {}),
          ...(body.intervalMs !== undefined ? { intervalMs: body.intervalMs as number } : {}),
          ...(body.prompt !== undefined ? { prompt: body.prompt as string } : {}),
          ...(body.connectorId !== undefined
            ? { connectorId: body.connectorId as string | null }
            : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled as boolean } : {}),
          ...(body.budgetTokens !== undefined
            ? { budgetTokens: body.budgetTokens as number }
            : {}),
        };
        const job = await deps.scheduler.updateJob(jobId, patch);
        return json({ ok: true, job });
      }

      return fail(404, "not_found");
    } catch (err: unknown) {
      if (err instanceof ConsolidationError) {
        return fail(400, err.code, { detail: err.message });
      }
      if (err instanceof SkillVaultError) {
        return fail(400, err.code, { detail: err.message });
      }
      if (err instanceof SchedulerError) {
        const status =
          err.code === "job_not_found" ? 404 : err.code === "job_exists" ? 409 : 400;
        return fail(status, err.code, { detail: err.message });
      }
      return fail(500, "harness_error");
    }
  };
}
