import { lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { ModuleHost } from "../../modules/src/index.ts";
import type { ConnectorRegistry } from "../../connectors/src/index.ts";
import type { BoardStore } from "../../../modules/caesar-board/src/index.ts";
import {
  auditSkillContent,
  type BusinessMetricDomain,
  type BusinessStage,
  type BusinessStore,
  type GoalHorizon,
  type GoalStatus,
  type OmarchyBridge,
  type SkillsManager,
} from "../../../modules/caesar-business/src/index.ts";
import {
  applyExecutorRules,
  approve as approveMission,
  canonicalDocPath,
  cardsPlaced as reportCardsPlaced,
  control as controlMission,
  createMission,
  executorRules,
  planResult as applyMissionPlan,
  sweep as sweepMission,
  view as viewMission,
  type Command as MissionCommand,
  type Mission,
} from "../../../modules/caesar-missions/src/index.ts";

export interface Slice7ApiDeps {
  modules: ModuleHost;
  board: BoardStore;
  business: BusinessStore;
  skills: SkillsManager;
  omarchy: OmarchyBridge;
  connectors?: ConnectorRegistry;
  missionsFile: string;
  /** Physical directory backing mission.docsRoot; delivered documents must exist here as real files. */
  docsRoot?: string;
  clock?: () => Date;
  authorize: (request: Request) => boolean | Promise<boolean>;
}

interface PersistedMissionsState {
  version: 1;
  missions: Mission[];
  plannerPrompts: Record<string, { attempt: number; prompt: string }>;
  filedDocuments: Array<{ missionId: string; title: string; documents: Array<{ stepIdx: number; path: string }>; filedAt: string }>;
}

interface ExecutedCommandReport {
  type: string;
  status: "executed" | "not_connected" | "unimplemented";
  detail?: Record<string, unknown>;
  error?: string;
}

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const fail = (status: number, error: string) => json({ ok: false, error }, status);

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const text = await request.text();
  if (text.length > 128 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createSlice7Api(deps: Slice7ApiDeps) {
  const clock = deps.clock ?? (() => new Date());
  const physicalDocsRoot = resolve(deps.docsRoot ?? join(dirname(deps.missionsFile), "docs"));
  let missionStore: PersistedMissionsState | null = null;

  /**
   * Verifies that a delivered document path is canonical under `missionDocsRoot`,
   * traverses zero symlinks, resolves inside `physicalDocsRoot`, and exists as a regular file.
   */
  async function verifyDeliveredDocument(docRelPath: string, missionDocsRoot: string): Promise<string | null> {
    const canonical = canonicalDocPath(docRelPath, missionDocsRoot);
    if (!canonical) return null;
    const underRoot = canonical.slice(missionDocsRoot.length + 1);
    const segments = underRoot.split("/").filter(Boolean);
    if (segments.length === 0) return null;
    let rootReal: string;
    try {
      const rootSt = await lstat(physicalDocsRoot);
      if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return null;
      rootReal = await realpath(physicalDocsRoot);
    } catch {
      return null;
    }
    let cur = physicalDocsRoot;
    for (let i = 0; i < segments.length; i++) {
      cur = join(cur, segments[i]!);
      try {
        const st = await lstat(cur);
        if (st.isSymbolicLink()) return null;
        if (i < segments.length - 1 ? !st.isDirectory() : !st.isFile()) return null;
      } catch {
        return null;
      }
    }
    try {
      const fileReal = await realpath(cur);
      if (!fileReal.startsWith(rootReal + sep)) return null;
      return canonical;
    } catch {
      return null;
    }
  }

  async function loadMissionStore(): Promise<PersistedMissionsState> {
    if (missionStore) return missionStore;
    try {
      const raw = JSON.parse(await readFile(deps.missionsFile, "utf8")) as Partial<PersistedMissionsState>;
      missionStore = {
        version: 1,
        missions: Array.isArray(raw.missions) ? raw.missions : [],
        plannerPrompts: raw.plannerPrompts && typeof raw.plannerPrompts === "object" ? raw.plannerPrompts : {},
        filedDocuments: Array.isArray(raw.filedDocuments) ? raw.filedDocuments : [],
      };
    } catch {
      missionStore = { version: 1, missions: [], plannerPrompts: {}, filedDocuments: [] };
    }
    return missionStore;
  }

  async function saveMissionStore(next: PersistedMissionsState): Promise<void> {
    await mkdir(dirname(deps.missionsFile), { recursive: true });
    const tmp = `${deps.missionsFile}.tmp-${randomUUID()}`;
    const fh = await open(tmp, "wx", 0o600);
    try {
      await fh.writeFile(JSON.stringify(next, null, 2));
      await fh.sync();
    } finally {
      await fh.close();
    }
    try {
      await rename(tmp, deps.missionsFile);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    missionStore = next;
  }

  /**
   * Materializes mission commands against BoardStore and durable mission store.
   * Any unknown command is explicitly surfaced as status: "unimplemented" (never falsely claimed dispatched).
   */
  async function executeMissionCommands(
    store: PersistedMissionsState,
    mission: Mission,
    initialCommands: MissionCommand[],
    now: string,
  ): Promise<{ mission: Mission; commands: MissionCommand[]; executed: ExecutedCommandReport[] }> {
    let curMission = mission;
    const allCommands: MissionCommand[] = [...initialCommands];
    const executed: ExecutedCommandReport[] = [];
    const queue: MissionCommand[] = [...initialCommands];

    while (queue.length > 0) {
      const placedCards: Array<{ idx: number; cardId: string }> = [];
      const batch = queue.splice(0, queue.length);

      for (const cmd of batch) {
        if (cmd.type === "ask_planner") {
          store.plannerPrompts[curMission.id] = { attempt: cmd.attempt, prompt: cmd.prompt };
          executed.push({ type: cmd.type, status: "executed", detail: { attempt: cmd.attempt } });
        } else if (cmd.type === "create_card") {
          const order = await deps.board.createOrder(
            `[${curMission.id}#${cmd.stepIdx + 1}] ${cmd.title}`,
            cmd.agent,
            {
              missionId: curMission.id,
              stepIdx: cmd.stepIdx,
              brief: cmd.brief,
              parentSteps: cmd.parentSteps,
              maxRuntimeMin: cmd.maxRuntimeMin,
            },
          );
          placedCards.push({ idx: cmd.stepIdx, cardId: order.id });
          executed.push({ type: cmd.type, status: "executed", detail: { stepIdx: cmd.stepIdx, cardId: order.id } });
        } else if (cmd.type === "run_step") {
          const dispatched = await deps.board.dispatchOrder(cmd.cardId, "local");
          if (dispatched.dispatched) {
            executed.push({
              type: cmd.type,
              status: "executed",
              detail: {
                stepIdx: cmd.stepIdx,
                cardId: cmd.cardId,
                runId: dispatched.run.id,
                runStatus: dispatched.run.status,
              },
            });
          } else if (dispatched.reason === "executor_not_connected") {
            executed.push({
              type: cmd.type,
              status: "not_connected",
              error: "No trusted step executor is configured; order remains queued on Board.",
            });
          } else {
            executed.push({
              type: cmd.type,
              status: "unimplemented",
              error: `Board order '${cmd.cardId}' could not be dispatched (${dispatched.reason}).`,
            });
          }
        } else if (cmd.type === "archive_card") {
          const boardState = await deps.board.getState();
          const order = boardState.orders.find((o) => o.id === cmd.cardId);
          if (order?.runId) {
            await deps.board.stopRun(order.runId);
          }
          executed.push({ type: cmd.type, status: "executed", detail: { cardId: cmd.cardId, reason: cmd.reason } });
        } else if (cmd.type === "file_document") {
          store.filedDocuments.unshift({
            missionId: cmd.missionId,
            title: cmd.title,
            documents: cmd.documents,
            filedAt: now,
          });
          await deps.board.addStickyNote(
            `Filed ${cmd.missionId}: ${cmd.title} (${cmd.documents.map((d) => d.path).join(", ")})`,
            "green",
          );
          executed.push({ type: cmd.type, status: "executed", detail: { count: cmd.documents.length } });
        } else if (cmd.type === "notify_owner") {
          executed.push({ type: cmd.type, status: "executed", detail: { reason: cmd.reason, text: cmd.text } });
        } else {
          executed.push({
            type: (cmd as { type?: string }).type ?? "unknown",
            status: "unimplemented",
            error: "Command is not implemented by the shell host.",
          });
        }
      }

      if (placedCards.length > 0 && curMission.status === "placing") {
        if (!deps.board.hasRunner()) {
          // Do not transition mission to "running" without a trusted executor; keep cards queued and mission pending.
          executed.push({
            type: "run_step",
            status: "not_connected",
            error: "No trusted step executor is configured; cards are queued on Board and mission remains pending.",
          });
        } else {
          const afterPlace = reportCardsPlaced(curMission, { placed: placedCards, now });
          curMission = afterPlace.mission;
          allCommands.push(...afterPlace.commands);
          queue.push(...afterPlace.commands);
        }
      }
    }

    if (curMission.status !== "planning") {
      delete store.plannerPrompts[curMission.id];
    }

    return { mission: curMission, commands: allCommands, executed };
  }

  return async function slice7Api(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    const isBusinessPath =
      path === "/api/business" ||
      path.startsWith("/api/business/") ||
      path === "/api/skills" ||
      path.startsWith("/api/skills/") ||
      path === "/api/omarchy" ||
      path.startsWith("/api/omarchy/");
    const isMissionsPath = path === "/api/missions" || path.startsWith("/api/missions/");
    if (!isBusinessPath && !isMissionsPath) return null;

    const isOwner = await deps.authorize(request);

    // ── Caesar Missions (A-050, A-051, A-263) ──────────────────────────────
    if (isMissionsPath) {
      if (deps.modules.get("caesar-missions")?.status !== "enabled") {
        return fail(503, "module_disabled");
      }
      const lang = url.searchParams.get("lang") === "pl" ? "pl" : "en";
      const now = clock().toISOString();
      try {
        if (path === "/api/missions" && method === "GET") {
          const store = await loadMissionStore();
          return json({
            ok: true,
            executorConnected: deps.board.hasRunner(),
            missions: store.missions.map((m) => ({
              ...viewMission(m, lang),
              plannerPrompt: store.plannerPrompts[m.id] ?? null,
            })),
            filedDocuments: store.filedDocuments,
          });
        }
        if (path === "/api/missions" && method === "POST") {
          if (!isOwner) return fail(403, "owner_only");
          const b = await readJson(request);
          if (!b || typeof b.objective !== "string") return fail(400, "invalid_request");
          const store = await loadMissionStore();
          const id = typeof b.id === "string" && b.id.trim() ? b.id.trim() : `M-${store.missions.length + 1}`;
          const created = createMission({
            id,
            objective: b.objective,
            team: Array.isArray(b.team) && b.team.length
              ? b.team
              : [deps.connectors?.getPrimaryConnectorId() ?? "primary"],
            limits: b.limits,
            review: b.review,
            strict: b.strict,
            now,
          });
          const ran = await executeMissionCommands(store, created.mission, created.commands, now);
          store.missions = [ran.mission, ...store.missions];
          await saveMissionStore(store);
          return json(
            {
              ok: true,
              mission: ran.mission,
              commands: ran.commands,
              executed: ran.executed,
              plannerPrompt: store.plannerPrompts[ran.mission.id] ?? null,
              view: viewMission(ran.mission, lang),
            },
            201,
          );
        }
        if (path === "/api/missions/executor-rules" && method === "POST") {
          const b = (await readJson(request)) ?? {};
          const name = typeof b.name === "string" ? b.name : undefined;
          if (typeof b.prompt === "string") {
            const applied = applyExecutorRules(b.prompt, lang, name);
            if (!applied.ok) return fail(422, applied.error);
            return json(applied);
          }
          return json({ ok: true, block: executorRules(lang, name) });
        }
        const mMatch = path.match(/^\/api\/missions\/([^/]+)\/(plan|approve|sweep|control)$/);
        if (mMatch && method === "POST") {
          const id = decodeURIComponent(mMatch[1]!);
          const op = mMatch[2]!;
          if ((op === "approve" || op === "control" || op === "sweep") && !isOwner) return fail(403, "owner_only");
          const store = await loadMissionStore();
          const idx = store.missions.findIndex((m) => m.id === id);
          if (idx === -1) return fail(404, "not_found");
          const current = store.missions[idx]!;
          const ownerPrincipal = { role: "owner", id: "owner" } as const;
          const b = (await readJson(request)) ?? {};

          let stepRes: { mission: Mission; commands: MissionCommand[] };
          if (op === "approve") {
            // Require the exact planHash shown to the owner; NEVER read caller-supplied principal or approval.by.
            const suppliedHash = typeof b.planHash === "string" ? b.planHash.trim() : "";
            if (!suppliedHash) return fail(400, "plan_hash_required");
            stepRes = approveMission(current, {
              principal: ownerPrincipal,
              approval: { planHash: suppliedHash },
              now,
            });
          } else if (op === "plan") {
            stepRes = applyMissionPlan(current, { text: typeof b.text === "string" ? b.text : "", now });
          } else if (op === "sweep") {
            // NEVER trust caller-supplied observed arrays; derive exclusively from trusted executor runs + on-disk doc verification.
            if (!deps.board.hasRunner() && current.status === "placing") {
              return json({
                ok: true,
                executorConnected: false,
                mission: current,
                commands: [],
                executed: [
                  {
                    type: "sweep",
                    status: "not_connected",
                    error: "No trusted step executor is configured; mission remains pending.",
                  },
                ],
                plannerPrompt: store.plannerPrompts[current.id] ?? null,
                view: viewMission(current, lang),
              });
            }
            const boardState = await deps.board.getState();
            const observed = await Promise.all(
              current.steps
                .filter((s) => s.cardId)
                .map(async (s) => {
                  const order = boardState.orders.find((o) => o.id === s.cardId);
                  const run = order?.runId ? boardState.runs.find((r) => r.id === order.runId) : undefined;
                  const trustedDone = run?.status === "done" && run.provenance === "executor";
                  const verifiedDoc =
                    trustedDone && run.document
                      ? await verifyDeliveredDocument(run.document, current.docsRoot)
                      : null;
                  const state =
                    !order
                      ? "missing"
                      : trustedDone
                        ? "done"
                        : run?.status === "failed" || run?.status === "stopped"
                          ? "failed"
                          : "running";
                  return {
                    cardId: s.cardId!,
                    state,
                    ...(verifiedDoc ? { documents: { workspace: verifiedDoc } } : {}),
                  };
                }),
            );
            stepRes = sweepMission(current, { observed, now });
          } else {
            stepRes = controlMission(current, {
              principal: ownerPrincipal,
              action: typeof b.action === "string" ? b.action : "",
              note: typeof b.note === "string" ? b.note : undefined,
              agent: typeof b.agent === "string" ? b.agent : undefined,
              now,
            });
          }

          const ran = await executeMissionCommands(store, stepRes.mission, stepRes.commands, now);
          store.missions[idx] = ran.mission;
          await saveMissionStore(store);
          return json({
            ok: true,
            executorConnected: deps.board.hasRunner(),
            mission: ran.mission,
            commands: ran.commands,
            executed: ran.executed,
            plannerPrompt: store.plannerPrompts[ran.mission.id] ?? null,
            view: viewMission(ran.mission, lang),
          });
        }
        return fail(404, "not_found");
      } catch (err: unknown) {
        const code = err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
          ? (err as { code: string }).code
          : null;
        if (code) return fail(422, code);
        return fail(400, err instanceof Error ? err.message : "mission_error");
      }
    }

    if (deps.modules.get("caesar-business")?.status !== "enabled") {
      return fail(503, "module_disabled");
    }

    // Owner-only protection across Business, Skills, and Omarchy (no owner data to agents)
    if (!isOwner) return fail(403, "owner_only");

    // ── Business Page (A-117, A-244, A-284) ────────────────────────────────
    if (path === "/api/business" && method === "GET") {
      return json({ ok: true, business: await deps.business.getPage() });
    }
    if (path === "/api/business/figures" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.key !== "string" || typeof b.value !== "number" || typeof b.source !== "string") {
        return fail(400, "invalid_request");
      }
      try {
        const figure = await deps.business.recordFigure({
          key: b.key,
          value: b.value,
          source: b.source,
          label: typeof b.label === "string" ? b.label : undefined,
          domain: typeof b.domain === "string" ? (b.domain as BusinessMetricDomain) : undefined,
          unit: typeof b.unit === "string" ? b.unit : undefined,
        });
        return json({ ok: true, figure, business: await deps.business.getPage() }, 201);
      } catch (err: unknown) {
        return fail(422, err instanceof Error ? err.message : "invalid_request");
      }
    }
    if (path === "/api/business/finances" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.label !== "string" || typeof b.amount !== "number") return fail(400, "invalid_request");
      try {
        const entry = await deps.business.addManualFinanceEntry({
          date: typeof b.date === "string" ? b.date : "",
          label: b.label,
          amount: b.amount,
          currency: typeof b.currency === "string" ? b.currency : undefined,
          category: typeof b.category === "string" ? b.category : undefined,
        });
        return json({ ok: true, entry, business: await deps.business.getPage() }, 201);
      } catch (err: unknown) {
        return fail(422, err instanceof Error ? err.message : "invalid_request");
      }
    }
    if (path === "/api/business/csv/preview" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.csv !== "string") return fail(400, "invalid_request");
      const preview = deps.business.previewCsvImport(b.csv, typeof b.filename === "string" ? b.filename : "import.csv");
      return json({ ok: true, preview });
    }
    if (path === "/api/business/csv/commit" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.previewId !== "string") return fail(400, "invalid_request");
      const committed = await deps.business.commitCsvImport(b.previewId);
      if (!committed) return fail(404, "not_found");
      return json({ ok: true, ...committed, business: await deps.business.getPage() });
    }
    if (path === "/api/business/csv/undo" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const undone = await deps.business.undoLastImport();
      if (!undone) return fail(404, "not_found");
      return json({ ok: true, ...undone, business: await deps.business.getPage() });
    }
    if (path === "/api/business/card" && method === "PUT") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b) return fail(400, "invalid_request");
      try {
        const businessCard = await deps.business.updateBusinessCard({
          ...(typeof b.brandName === "string" ? { brandName: b.brandName } : {}),
          ...(typeof b.tagline === "string" ? { tagline: b.tagline } : {}),
          ...(typeof b.offer === "string" ? { offer: b.offer } : {}),
          ...(typeof b.positioning === "string" ? { positioning: b.positioning } : {}),
          ...(typeof b.website === "string" ? { website: b.website } : {}),
          ...(typeof b.contact === "string" ? { contact: b.contact } : {}),
          ...(typeof b.stage === "string" ? { stage: b.stage as BusinessStage } : {}),
        });
        return json({ ok: true, businessCard, business: await deps.business.getPage() });
      } catch (err: unknown) {
        return fail(422, err instanceof Error ? err.message : "invalid_request");
      }
    }
    if (path === "/api/business/goals" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.title !== "string") return fail(400, "invalid_request");
      try {
        const goal = await deps.business.createGoal({
          title: b.title,
          ...(typeof b.horizon === "string" ? { horizon: b.horizon as GoalHorizon } : {}),
          ...(typeof b.progress === "number" ? { progress: b.progress } : {}),
          ...(typeof b.status === "string" ? { status: b.status as GoalStatus } : {}),
          ...(Array.isArray(b.milestones)
            ? { milestones: b.milestones as Array<string | { id?: string; title: string; done?: boolean }> }
            : {}),
        });
        return json({ ok: true, goal, business: await deps.business.getPage() }, 201);
      } catch (err: unknown) {
        return fail(422, err instanceof Error ? err.message : "invalid_request");
      }
    }
    const goalMatch = path.match(/^\/api\/business\/goals\/([^/]+)$/);
    if (goalMatch && method === "PATCH") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b) return fail(400, "invalid_request");
      try {
        const goal = await deps.business.updateGoal(decodeURIComponent(goalMatch[1]!), {
          ...(typeof b.title === "string" ? { title: b.title } : {}),
          ...(typeof b.horizon === "string" ? { horizon: b.horizon as GoalHorizon } : {}),
          ...(typeof b.progress === "number" ? { progress: b.progress } : {}),
          ...(typeof b.status === "string" ? { status: b.status as GoalStatus } : {}),
          ...(Array.isArray(b.milestones)
            ? { milestones: b.milestones as Array<string | { id?: string; title: string; done?: boolean }> }
            : {}),
        });
        if (!goal) return fail(404, "not_found");
        return json({ ok: true, goal, business: await deps.business.getPage() });
      } catch (err: unknown) {
        return fail(422, err instanceof Error ? err.message : "invalid_request");
      }
    }
    if (goalMatch && method === "DELETE") {
      if (!isOwner) return fail(403, "owner_only");
      const deleted = await deps.business.deleteGoal(decodeURIComponent(goalMatch[1]!));
      if (!deleted) return fail(404, "not_found");
      return json({ ok: true, deleted: true, business: await deps.business.getPage() });
    }
    if (path === "/api/business/audience" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.name !== "string") return fail(400, "invalid_request");
      try {
        const segment = await deps.business.createAudienceSegment({
          name: b.name,
          ...(Array.isArray(b.painPoints)
            ? { painPoints: b.painPoints.filter((x): x is string => typeof x === "string") }
            : {}),
          ...(Array.isArray(b.channels)
            ? { channels: b.channels.filter((x): x is string => typeof x === "string") }
            : {}),
          ...(typeof b.estimatedReach === "number" ? { estimatedReach: b.estimatedReach } : {}),
          ...(typeof b.notes === "string" ? { notes: b.notes } : {}),
        });
        return json({ ok: true, segment, business: await deps.business.getPage() }, 201);
      } catch (err: unknown) {
        return fail(422, err instanceof Error ? err.message : "invalid_request");
      }
    }
    const audienceMatch = path.match(/^\/api\/business\/audience\/([^/]+)$/);
    if (audienceMatch && method === "PATCH") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b) return fail(400, "invalid_request");
      try {
        const segment = await deps.business.updateAudienceSegment(decodeURIComponent(audienceMatch[1]!), {
          ...(typeof b.name === "string" ? { name: b.name } : {}),
          ...(Array.isArray(b.painPoints)
            ? { painPoints: b.painPoints.filter((x): x is string => typeof x === "string") }
            : {}),
          ...(Array.isArray(b.channels)
            ? { channels: b.channels.filter((x): x is string => typeof x === "string") }
            : {}),
          ...(typeof b.estimatedReach === "number" ? { estimatedReach: b.estimatedReach } : {}),
          ...(typeof b.notes === "string" ? { notes: b.notes } : {}),
        });
        if (!segment) return fail(404, "not_found");
        return json({ ok: true, segment, business: await deps.business.getPage() });
      } catch (err: unknown) {
        return fail(422, err instanceof Error ? err.message : "invalid_request");
      }
    }
    if (audienceMatch && method === "DELETE") {
      if (!isOwner) return fail(403, "owner_only");
      const deleted = await deps.business.deleteAudienceSegment(decodeURIComponent(audienceMatch[1]!));
      if (!deleted) return fail(404, "not_found");
      return json({ ok: true, deleted: true, business: await deps.business.getPage() });
    }
    const setupMatch = path.match(/^\/api\/business\/setup\/([^/]+)$/);
    if (setupMatch && method === "PUT") {
      if (!isOwner) return fail(403, "owner_only");
      const b = (await readJson(request)) ?? {};
      const updated = await deps.business.toggleSetupItem(
        decodeURIComponent(setupMatch[1]!),
        typeof b.done === "boolean" ? b.done : undefined,
      );
      if (!updated) return fail(404, "not_found");
      return json({ ok: true, ...updated, business: await deps.business.getPage() });
    }

    // ── Skills Manager (A-224, A-272, A-278) ───────────────────────────────
    if (path === "/api/skills" && method === "GET") {
      return json({ ok: true, ...(await deps.skills.scan()) });
    }
    if (path === "/api/skills/audit" && method === "POST") {
      const b = await readJson(request);
      if (!b || typeof b.content !== "string") return fail(400, "invalid_request");
      return json({ ok: true, audit: auditSkillContent(b.content) });
    }
    if (path === "/api/skills/install" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.category !== "string" || typeof b.slug !== "string" || typeof b.content !== "string") {
        return fail(400, "invalid_request");
      }
      // Approval MUST come from the host owner gate, never from the request body.
      const res = await deps.skills.installSkill({
        category: b.category,
        slug: b.slug,
        content: b.content,
        approved: isOwner,
      });
      if (!res.ok) return fail(422, res.code);
      return json({ ok: true, path: res.path, audit: res.audit, ...(await deps.skills.scan()) }, 201);
    }
    const skillMatch = path.match(/^\/api\/skills\/([^/]+)$/);
    if (skillMatch && method === "GET") {
      const found = await deps.skills.readSkill(decodeURIComponent(skillMatch[1]!));
      if (!found) return fail(404, "not_found");
      return json({ ok: true, skill: found });
    }
    if (skillMatch && method === "DELETE") {
      if (!isOwner) return fail(403, "owner_only");
      const removed = await deps.skills.removeSkill(decodeURIComponent(skillMatch[1]!), isOwner);
      if (!removed) return fail(404, "not_found");
      return json({ ok: true, removed: true, ...(await deps.skills.scan()) });
    }

    // ── Omarchy Desktop Bridge (A-116) ─────────────────────────────────────
    if (path === "/api/omarchy/status" && method === "GET") {
      return json({ ok: true, omarchy: await deps.omarchy.status() });
    }
    if (path === "/api/omarchy/install" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = (await readJson(request)) ?? {};
      try {
        const status = await deps.omarchy.install(typeof b.execPath === "string" ? b.execPath : undefined);
        return json({ ok: true, omarchy: status });
      } catch (err: unknown) {
        return fail(400, err instanceof Error ? err.message : "invalid_exec_path");
      }
    }
    if (path === "/api/omarchy/remove" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const res = await deps.omarchy.remove();
      return json({ ...res, omarchy: await deps.omarchy.status() });
    }

    return fail(404, "not_found");
  };
}
