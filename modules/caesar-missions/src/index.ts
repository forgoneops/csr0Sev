// caesar-missions (A-050, A-051): missions with a plan, owner approval, steps as board cards with parent
// links, a dispatcher, a sweep that collects each step's document, review, and the Executor's rules block.
// Clean-room: written from a behaviour description only.
//
// Runs in the module sandbox (no network, no state, read-only folder). Every action takes the stored
// mission and returns { mission, commands, view }. The host stores the mission and carries out the
// commands (ask the planner, place cards, run steps, archive cards, file the result). Nothing here throws
// to the caller: the sandbox treats a throw as a crash and the host would disable the module.
// Self-contained on purpose: only this file is checksummed, so it imports nothing outside node:.
//
// Trust: this module cannot authenticate anyone; it sees only what the host passes. Owner actions
// (approve, accept, send back, replan, stop, cancel, clear) require `principal`, which the host must set
// from its own authenticated session and never copy from a request body. Nothing inside `approval` is
// identity: an approval only names the plan it approves (planHash).
import { createHash } from "node:crypto";

type Lang = "en" | "pl";
export type MissionStatus = "planning" | "awaiting_approval" | "placing" | "running" | "review" | "delivered" | "stopped" | "cancelled";
export type StepStatus = "pending" | "running" | "done" | "failed" | "cancelled";
export type ReportLength = "short" | "medium" | "long";

export interface Step {
  idx: number; title: string; agent: string; type: "work" | "revision"; needs: number[];
  status: StepStatus; cardId: string | null; document: string | null; attempts: number;
  startedAt: string | null; doneAt: string | null; note?: string; archived?: boolean;
}
export interface MissionEvent { at: string; kind: string; text: string }
export interface Mission {
  v: 1; id: string; objective: string; status: MissionStatus;
  limits: { timeMin: number; maxSteps: number; length: ReportLength };
  review: boolean; strict: boolean; team: string[]; docsRoot: string;
  createdAt: string; approvedAt: string | null; finishedAt: string | null;
  planAttempts: number; stopRequested: string | null; workMs: number; lastTick: string | null;
  steps: Step[]; events: MissionEvent[]; cleared: boolean; error: string | null;
}
export type Command =
  | { type: "ask_planner"; attempt: number; prompt: string }
  | { type: "create_card"; stepIdx: number; agent: string; title: string; brief: string; parentSteps: number[]; maxRuntimeMin: number }
  | { type: "run_step"; stepIdx: number; cardId: string; attempt: number }
  | { type: "archive_card"; stepIdx: number; cardId: string; reason: string }
  | { type: "file_document"; missionId: string; title: string; documents: { stepIdx: number; path: string }[] }
  | { type: "notify_owner"; reason: "plan_ready" | "review_ready" | "stopped" | "delivered"; text: string };

export const TIME_LIMITS = [15, 30, 60, 120, 240, 480] as const;
export const MAX_STEP_ATTEMPTS = 3; // first run plus two retries
const WORDS: Record<ReportLength, string> = { short: "300 to 500", medium: "800 to 1500", long: "2000 or more" };
const TERMINAL: ReadonlySet<MissionStatus> = new Set(["delivered", "stopped", "cancelled"]);
const AGENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
const MID = /^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/;

class MissionError extends Error { constructor(readonly code: string) { super(code); } }
const fail = (code: string): never => { throw new MissionError(code); };
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
const iso = (v: unknown): string => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : fail("invalid_time"));
const clone = (m: Mission): Mission => JSON.parse(JSON.stringify(m));
const log = (m: Mission, at: string, kind: string, text: string) => { m.events.push({ at, kind, text: text.slice(0, 500) }); if (m.events.length > 200) m.events.splice(0, m.events.length - 200); };
const cleanText = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max) : "");

// ---------- create and plan ----------

export function createMission(p: Record<string, unknown>): { mission: Mission; commands: Command[] } {
  const now = iso(p.now);
  const id = typeof p.id === "string" && MID.test(p.id) ? p.id : fail("invalid_id");
  const objective = cleanText(p.objective, 4000) || fail("objective_required");
  const team = Array.isArray(p.team) ? [...new Set(p.team.filter((a): a is string => typeof a === "string" && AGENT.test(a)))] : [];
  if (!team.length || team.length !== (p.team as unknown[]).length) fail("invalid_team");
  const l = obj(p.limits) ?? {};
  const timeMin = l.timeMin ?? 60, maxSteps = l.maxSteps ?? 5, length = l.length ?? "medium";
  if (!TIME_LIMITS.includes(timeMin as never)) fail("invalid_time_limit");
  if (!Number.isInteger(maxSteps) || (maxSteps as number) < 2 || (maxSteps as number) > 8) fail("invalid_step_limit");
  if (typeof length !== "string" || !Object.hasOwn(WORDS, length)) fail("invalid_length");
  const docsRoot = p.docsRoot === undefined ? DEFAULT_DOCS_ROOT : validRoot(p.docsRoot) ?? fail("invalid_docs_root");
  const m: Mission = {
    v: 1, id, objective, status: "planning", limits: { timeMin: timeMin as number, maxSteps: maxSteps as number, length: length as ReportLength },
    review: p.review !== false, strict: p.strict === true, team, docsRoot, createdAt: now, approvedAt: null, finishedAt: null,
    planAttempts: 1, stopRequested: null, workMs: 0, lastTick: null, steps: [], events: [], cleared: false, error: null,
  };
  log(m, now, "created", `Mission created for ${team.join(", ")}.`);
  return { mission: m, commands: [{ type: "ask_planner", attempt: 1, prompt: plannerPrompt(m) }] };
}

export function plannerPrompt(m: Mission): string {
  return [
    `Plan this mission in at most ${m.limits.maxSteps} steps.`,
    `Goal: ${m.objective}`,
    `Team (use only these agent ids): ${m.team.join(", ")}`,
    `Answer with only a JSON array, one object per step: {"agent": "<id>", "title": "<what this step delivers>", "needs": [<numbers of earlier steps it waits for, counting from 0>]}.`,
  ].join("\n");
}

/** Finds the first JSON array in the planner's answer, so surrounding chatter does not break it. */
export function parsePlan(text: string, m: Pick<Mission, "team" | "strict" | "limits">): { ok: true; steps: Step[]; notes: string[] } | { ok: false; reason: string } {
  let raw: unknown = null;
  for (let start = text.indexOf("["); start !== -1 && raw === null; start = text.indexOf("[", start + 1)) {
    for (let end = text.lastIndexOf("]"); end > start; end = text.lastIndexOf("]", end - 1)) {
      try { const v = JSON.parse(text.slice(start, end + 1)); if (Array.isArray(v)) { raw = v; break; } } catch { /* try a shorter slice */ }
    }
  }
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, reason: "no list of steps in the answer" };
  if (raw.length > m.limits.maxSteps) return { ok: false, reason: `plan has ${raw.length} steps, the limit is ${m.limits.maxSteps}` };
  const steps: Step[] = [], notes: string[] = [];
  for (const [idx, r] of raw.entries()) {
    const s = obj(r);
    const title = cleanText(s?.title, 200);
    if (!s || !title) return { ok: false, reason: `step ${idx} has no title` };
    let agent = typeof s.agent === "string" ? s.agent.trim() : "";
    if (!m.team.includes(agent)) {
      if (m.strict) return { ok: false, reason: `step ${idx} names '${agent || "nobody"}', who is not on the picked team` };
      notes.push(`Step ${idx} named '${agent || "nobody"}'; given to ${m.team[0]} instead.`);
      agent = m.team[0]!;
    }
    const needs = Array.isArray(s.needs) ? s.needs : [];
    // Only earlier steps: this also rules out cycles.
    if (!needs.every(n => Number.isInteger(n) && n >= 0 && n < idx)) return { ok: false, reason: `step ${idx} waits for a step that is not before it` };
    steps.push(blankStep(idx, title, agent, "work", [...new Set(needs as number[])].sort((a, b) => a - b)));
  }
  return { ok: true, steps, notes };
}

const blankStep = (idx: number, title: string, agent: string, type: Step["type"], needs: number[]): Step =>
  ({ idx, title, agent, type, needs, status: "pending", cardId: null, document: null, attempts: 0, startedAt: null, doneAt: null });

export function planResult(m0: Mission, p: Record<string, unknown>): { mission: Mission; commands: Command[] } {
  const m = clone(m0), now = iso(p.now);
  if (m.status !== "planning") fail("not_planning");
  const parsed = parsePlan(typeof p.text === "string" ? p.text.slice(0, 32_000) : "", m);
  if (parsed.ok) {
    m.steps = parsed.steps;
    for (const n of parsed.notes) log(m, now, "plan_note", n);
    return ready(m, now);
  }
  log(m, now, "plan_unreadable", `Planner answer ${m.planAttempts}: ${parsed.reason}.`);
  if (m.planAttempts < 2) {
    m.planAttempts++;
    return { mission: m, commands: [{ type: "ask_planner", attempt: m.planAttempts, prompt: `${plannerPrompt(m)}\nYour last answer could not be used (${parsed.reason}). Reply with the JSON array only.` }] };
  }
  if (m.strict) return stop(m, now, `No usable plan after two answers (${parsed.reason}).`, []);
  m.steps = [blankStep(0, m.objective.slice(0, 200), m.team[0]!, "work", [])];
  log(m, now, "plan_fallback", "No usable plan after two answers; using one step for the whole goal.");
  return ready(m, now);
}

function ready(m: Mission, now: string) {
  m.status = "awaiting_approval";
  log(m, now, "plan_ready", `Plan of ${m.steps.length} steps is waiting for your approval.`);
  return { mission: m, commands: [{ type: "notify_owner" as const, reason: "plan_ready" as const, text: `Mission ${m.id}: plan ready for approval.` }] };
}

// ---------- owner principal and plan hash ----------

export interface Principal { role: "owner"; id: string }
/** The host-attested caller. Only role "owner" may act; anything else, or nothing, is refused. */
function requireOwner(p: Record<string, unknown>): Principal {
  const pr = obj(p.principal);
  if (!pr || pr.role !== "owner" || typeof pr.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,63}$/.test(pr.id)) return fail("owner_principal_required");
  return { role: "owner", id: pr.id };
}

/** Names exactly what the owner saw: goal, limits, docs root, and every step's title, agent and needs. */
export function planHash(m: Mission): string {
  const plan = { objective: m.objective, limits: m.limits, team: m.team, docsRoot: m.docsRoot, steps: m.steps.map(s => [s.idx, s.title, s.agent, s.type, s.needs]) };
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}

// ---------- approve and place cards ----------

/** The step brief: every step must deliver one document. */
export function stepBrief(m: Mission, s: Step): string {
  const workSteps = Math.max(1, m.steps.length);
  const share = Math.max(5, Math.floor(m.limits.timeMin / workSteps));
  return [
    `Mission ${m.id}, step ${s.idx + 1} of ${m.steps.length}${s.type === "revision" ? " (revision)" : ""}: ${s.title}`,
    `Goal of the whole mission: ${m.objective}`,
    ...(s.note ? [`Owner's note: ${s.note}`] : []),
    `Deliver exactly one Markdown document: a title, short headings, the sources you used, about ${WORDS[m.limits.length]} words.`,
    `You have about ${share} minutes. Do not spend money and do not send anything outside without the owner's yes.`,
    `End your reply with one line giving the full path of the document. A step without a document is not done.`,
  ].join("\n");
}

export function approve(m0: Mission, p: Record<string, unknown>): { mission: Mission; commands: Command[] } {
  const m = clone(m0), now = iso(p.now);
  if (m.status !== "awaiting_approval") fail("not_awaiting_approval");
  const who = requireOwner(p);
  // The approval must name this exact plan, so a plan changed after the owner looked cannot ride on it.
  if (obj(p.approval)?.planHash !== planHash(m)) fail("approval_does_not_match_plan");
  m.status = "placing"; m.approvedAt = now;
  log(m, now, "approved", `Plan approved by ${who.id}.`);
  return { mission: m, commands: m.steps.map(s => cardFor(m, s)) };
}

const cardFor = (m: Mission, s: Step): Command => ({ type: "create_card", stepIdx: s.idx, agent: s.agent, title: s.title, brief: stepBrief(m, s), parentSteps: s.needs, maxRuntimeMin: m.limits.timeMin });

/** If any card could not be placed, nothing runs: placed cards are archived and the mission stops. */
export function cardsPlaced(m0: Mission, p: Record<string, unknown>): { mission: Mission; commands: Command[] } {
  const m = clone(m0), now = iso(p.now);
  if (m.status !== "placing") fail("not_placing");
  const placed = Array.isArray(p.placed) ? p.placed.map(obj).filter(Boolean) as Record<string, unknown>[] : [];
  // A card id names one step's card. A repeat (in this report, or an id another step already holds)
  // would let one card's result complete two steps, so the whole report is refused and nothing changes.
  const ids = placed.map(r => r.cardId), idxs = placed.map(r => r.idx);
  const held = new Set(m.steps.map(s => s.cardId).filter(Boolean));
  if (new Set(ids).size !== ids.length || new Set(idxs).size !== idxs.length || ids.some(id => typeof id === "string" && held.has(id))) fail("duplicate_card_id");
  for (const r of placed) {
    const s = m.steps.find(x => x.idx === r.idx && x.cardId === null);
    if (s && typeof r.cardId === "string" && r.cardId.length > 0 && r.cardId.length <= 100) s.cardId = r.cardId;
  }
  const missing = m.steps.filter(s => s.status === "pending" && s.cardId === null);
  if (missing.length) return stop(m, now, `Could not place the card for step ${missing.map(s => s.idx + 1).join(", ")}; nothing was started.`, archiveAll(m, "placement failed"));
  m.status = "running"; m.lastTick = now;
  log(m, now, "placed", `${m.steps.length} cards placed.`);
  return dispatch(m, now, []);
}

// ---------- dispatcher ----------

function tick(m: Mission, now: string) {
  if (m.lastTick && m.steps.some(s => s.status === "running")) m.workMs += Math.max(0, Date.parse(now) - Date.parse(m.lastTick));
  m.lastTick = now;
}

/** Starts every step whose card is placed and whose needs are done. Stops land here, between steps. */
function dispatch(m: Mission, now: string, commands: Command[]): { mission: Mission; commands: Command[] } {
  if (m.status !== "running") return { mission: m, commands };
  if (!m.stopRequested && m.workMs >= m.limits.timeMin * 60_000) {
    m.stopRequested = `time limit of ${m.limits.timeMin} minutes reached`;
    log(m, now, "time_limit", "Time limit reached; no new step will start.");
  }
  const anyRunning = m.steps.some(s => s.status === "running");
  if (m.stopRequested) {
    if (anyRunning) return { mission: m, commands };
    return stop(m, now, `Stopped between steps: ${m.stopRequested}.`, [...commands, ...archiveAll(m, "stopped")]);
  }
  const done = new Set(m.steps.filter(s => s.status === "done").map(s => s.idx));
  for (const s of m.steps) {
    if (s.status !== "pending" || !s.cardId || !s.needs.every(n => done.has(n))) continue;
    s.status = "running"; s.startedAt = now; s.attempts++;
    commands.push({ type: "run_step", stepIdx: s.idx, cardId: s.cardId, attempt: s.attempts });
    log(m, now, "step_started", `Step ${s.idx + 1} (${s.agent}) started, attempt ${s.attempts}.`);
  }
  if (m.steps.every(s => s.status === "done" || s.status === "cancelled")) {
    m.status = "review";
    log(m, now, "review", "Every step delivered its document.");
    if (!m.review) return accept(m, now, commands);
    commands.push({ type: "notify_owner", reason: "review_ready", text: `Mission ${m.id}: result ready for your review.` });
  }
  return { mission: m, commands };
}

// ---------- sweep ----------

/**
 * Canonical form of a document path the board reported, or null. Accepts only relative paths inside the
 * mission's documents root. Refused: absolute (/x, \\x), drive-qualified (C:x, C:\\x), UNC (\\\\host),
 * any ':' (drive letters, Windows stream names), '..', control characters. '.' and repeated
 * separators are folded away, '\\' becomes '/'.
 */
export function canonicalDocPath(v: unknown, root: string): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > 500) return null;
  if (/[\u0000-\u001f\u007f:]/.test(v) || /^[\\/]/.test(v)) return null;
  const parts: string[] = [];
  for (const seg of v.split(/[\\/]+/)) {
    if (seg === "" || seg === ".") continue;
    if (seg === ".." || /^\.+$/.test(seg) || seg !== seg.trim()) return null;
    parts.push(seg);
  }
  const path = parts.join("/");
  return path.startsWith(`${root}/`) && path.length > root.length + 1 ? path : null;
}
const DEFAULT_DOCS_ROOT = "docs";
/** A documents root is itself a canonical relative path. */
function validRoot(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const c = canonicalDocPath(`${v}/x`, v.replace(/[\\/]+$/, ""));
  return c ? c.slice(0, -2) : null;
}

/**
 * Reads what the board reports for each card. A finished card counts as done only with a document,
 * looked for in both places the runtime may keep it. Same observation twice gives the same state.
 */
export function sweep(m0: Mission, p: Record<string, unknown>): { mission: Mission; commands: Command[] } {
  const m = clone(m0), now = iso(p.now);
  if (m.status !== "running") return { mission: m, commands: [] };
  tick(m, now);
  const commands: Command[] = [];
  const seen = Array.isArray(p.observed) ? p.observed.map(obj).filter(Boolean) as Record<string, unknown>[] : [];
  for (const o of seen) {
    const s = m.steps.find(x => x.cardId !== null && x.cardId === o.cardId);
    if (!s || s.status !== "running") continue;
    if (o.state === "running") continue;
    const docs = obj(o.documents) ?? {};
    const doc = [docs.workspace, docs.attachments].map(d => canonicalDocPath(d, m.docsRoot)).find(Boolean) ?? null;
    if (o.state === "done" && doc) {
      s.status = "done"; s.document = doc; s.doneAt = now;
      log(m, now, "step_done", `Step ${s.idx + 1} delivered ${doc}.`);
      continue;
    }
    const why = o.state === "done" ? "finished without a document" : o.state === "failed" ? "failed" : "card is gone from the board";
    if (s.attempts < MAX_STEP_ATTEMPTS && o.state !== "missing") {
      s.status = "pending"; s.startedAt = null;
      log(m, now, "step_retry", `Step ${s.idx + 1} ${why}; trying again.`);
    } else {
      s.status = "failed";
      log(m, now, "step_failed", `Step ${s.idx + 1} ${why}.`);
      // No delivery with holes: a step that cannot deliver stops the mission once nothing else runs.
      m.stopRequested ??= `step ${s.idx + 1} ${why}`;
    }
  }
  return dispatch(m, now, commands);
}

// ---------- review and control ----------

function archiveAll(m: Mission, reason: string): Command[] {
  const out: Command[] = [];
  for (const s of m.steps) {
    // Each card is archived once, so a replan after a stop does not repeat the stop's archives.
    if (s.cardId && s.status !== "done" && !s.archived) { out.push({ type: "archive_card", stepIdx: s.idx, cardId: s.cardId, reason }); s.archived = true; }
    if (s.status === "pending" || s.status === "running") s.status = "cancelled";
  }
  return out;
}

function stop(m: Mission, now: string, why: string, commands: Command[]) {
  m.status = "stopped"; m.finishedAt = now; m.error = why; m.stopRequested = null;
  log(m, now, "stopped", why);
  return { mission: m, commands: [...commands, { type: "notify_owner" as const, reason: "stopped" as const, text: `Mission ${m.id} stopped: ${why}` }] };
}

function accept(m: Mission, now: string, commands: Command[]) {
  m.status = "delivered"; m.finishedAt = now;
  log(m, now, "delivered", "Result delivered to Docs.");
  const documents = m.steps.filter(s => s.status === "done" && s.document).map(s => ({ stepIdx: s.idx, path: s.document! }));
  return { mission: m, commands: [...commands, { type: "file_document" as const, missionId: m.id, title: m.objective.slice(0, 120), documents }, { type: "notify_owner" as const, reason: "delivered" as const, text: `Mission ${m.id} delivered.` }] };
}

export function control(m0: Mission, p: Record<string, unknown>): { mission: Mission; commands: Command[] } {
  const m = clone(m0), now = iso(p.now);
  const who = requireOwner(p);
  switch (p.action) {
    case "stop": {
      if (m.status === "running") { tick(m, now); m.stopRequested = "owner pressed Stop"; log(m, now, "stop_requested", "Stop requested; the running step finishes first."); return dispatch(m, now, []); }
      if (m.status === "planning" || m.status === "awaiting_approval" || m.status === "placing" || m.status === "review") return stop(m, now, "Owner pressed Stop.", archiveAll(m, "stopped"));
      return fail("cannot_stop");
    }
    case "cancel":
      if (TERMINAL.has(m.status)) fail("already_finished");
      tick(m, now);
      m.status = "cancelled"; m.finishedAt = now; m.stopRequested = null;
      { const cmds = archiveAll(m, "cancelled"); log(m, now, "cancelled", "Owner cancelled the mission."); return { mission: m, commands: cmds }; }
    case "accept":
      if (m.status !== "review") fail("not_in_review");
      return accept(m, now, []);
    case "send_back": {
      if (m.status !== "review") fail("not_in_review");
      const note = cleanText(p.note, 2000) || fail("note_required");
      const last = [...m.steps].reverse().find(s => s.status === "done");
      const agent = p.agent === undefined ? last?.agent ?? m.team[0]! : typeof p.agent === "string" && m.team.includes(p.agent) ? p.agent : fail("agent_not_on_team");
      // Only one new revision step runs. Finished steps are never run (or paid for) again.
      const s = blankStep(m.steps.length, `Revise the result: ${note.slice(0, 150)}`, agent, "revision", []);
      s.note = note;
      m.steps.push(s);
      m.status = "placing";
      log(m, now, "sent_back", `${who.id} sent it back to ${agent} for one revision.`);
      return { mission: m, commands: [cardFor(m, s)] };
    }
    case "replan": {
      if (!["awaiting_approval", "review", "stopped", "running"].includes(m.status)) fail("cannot_replan");
      if (m.status === "running" && m.steps.some(s => s.status === "running")) fail("step_running_stop_first");
      const cmds = archiveAll(m, "replanning");
      m.steps = []; m.status = "planning"; m.planAttempts = 1; m.stopRequested = null; m.error = null; m.finishedAt = null; m.approvedAt = null;
      log(m, now, "replan", "Owner asked for a new plan.");
      return { mission: m, commands: [...cmds, { type: "ask_planner", attempt: 1, prompt: plannerPrompt(m) }] };
    }
    case "clear":
      if (!TERMINAL.has(m.status)) fail("not_finished");
      m.cleared = true;
      return { mission: m, commands: [] };
    default: return fail("unknown_control");
  }
}

// ---------- card view (UI contract) ----------

export interface MissionView {
  id: string; objective: string; status: MissionStatus; statusText: string; cleared: boolean; error: string | null; planHash: string | null;
  progress: { done: number; total: number; percent: number };
  workMinutes: number; timeLimitMinutes: number; cycleMinutes: number | null;
  cards: { idx: number; title: string; agent: string; type: Step["type"]; status: StepStatus; needs: number[]; document: string | null; attempts: number; blockedBy: number[] }[];
  actions: string[];
  lastEvents: MissionEvent[];
}
const STATUS_TEXT: Record<Lang, Record<MissionStatus, string>> = {
  en: { planning: "Planning", awaiting_approval: "Waiting for your approval", placing: "Placing cards", running: "Running", review: "Waiting for your review", delivered: "Delivered", stopped: "Stopped", cancelled: "Cancelled" },
  pl: { planning: "Planowanie", awaiting_approval: "Czeka na twoją zgodę", placing: "Układanie kart", running: "W toku", review: "Czeka na twoją ocenę", delivered: "Dostarczona", stopped: "Zatrzymana", cancelled: "Anulowana" },
};
const ACTIONS: Record<MissionStatus, string[]> = {
  planning: ["stop", "cancel"], awaiting_approval: ["approve", "replan", "stop", "cancel"], placing: ["stop", "cancel"],
  running: ["stop", "cancel", "replan"], review: ["accept", "send_back", "replan", "stop", "cancel"],
  delivered: ["clear"], stopped: ["replan", "clear"], cancelled: ["clear"],
};

export function view(m: Mission, lang: Lang = "en"): MissionView {
  const counted = m.steps.filter(s => s.status !== "cancelled");
  const done = counted.filter(s => s.status === "done").length;
  const doneSet = new Set(m.steps.filter(s => s.status === "done").map(s => s.idx));
  return {
    id: m.id, objective: m.objective, status: m.status, statusText: STATUS_TEXT[lang][m.status], cleared: m.cleared, error: m.error,
    planHash: m.status === "awaiting_approval" ? planHash(m) : null,
    progress: { done, total: counted.length, percent: counted.length ? Math.round((done / counted.length) * 100) : 0 },
    workMinutes: Math.round(m.workMs / 60_000), timeLimitMinutes: m.limits.timeMin,
    cycleMinutes: m.approvedAt && m.finishedAt ? Math.round((Date.parse(m.finishedAt) - Date.parse(m.approvedAt)) / 60_000) : null,
    cards: m.steps.map(s => ({ idx: s.idx, title: s.title, agent: s.agent, type: s.type, status: s.status, needs: s.needs, document: s.document, attempts: s.attempts, blockedBy: s.needs.filter(n => !doneSet.has(n)) })),
    actions: m.cleared ? [] : m.status === "running" && m.steps.some(s => s.status === "running") ? ACTIONS.running.filter(a => a !== "replan") : ACTIONS[m.status],
    lastEvents: m.events.slice(-10),
  };
}

// ---------- Executor rules ----------

export const RULES_BEGIN = "<!-- caesar:executor-rules:begin -->";
export const RULES_END = "<!-- caesar:executor-rules:end -->";
const RULES: Record<Lang, string[]> = {
  en: [
    "Show the owner the plan before you act on it.",
    "While working, post a progress line for each step: \"<your name>: step X of Y, <what you are doing>\". Never stay silent for more than a minute.",
    "Keep answers short. When you offer choices, number them 1, 2, 3.",
    "When you hand work to a teammate, say so in one line and name them.",
    "If something needs a command only the owner can run, stop, give the one exact command, wait for them to say it is done, then check it worked.",
    "Never spend money, never send the owner's data outside, and never publish or send anything without the owner's yes.",
    "Never make a service listen on all network interfaces.",
    "Every mission step ends with one Markdown document; give its full path on the last line.",
  ],
  pl: [
    "Pokaż właścicielowi plan, zanim zaczniesz go wykonywać.",
    "W trakcie pracy podawaj postęp dla każdego kroku: \"<twoje imię>: krok X z Y, <co robisz>\". Nigdy nie milcz dłużej niż minutę.",
    "Odpowiadaj krótko. Gdy dajesz wybór, numeruj opcje 1, 2, 3.",
    "Gdy przekazujesz pracę koledze z zespołu, powiedz to w jednym zdaniu i podaj jego imię.",
    "Jeśli potrzebne jest polecenie, które może uruchomić tylko właściciel, zatrzymaj się, podaj jedno dokładne polecenie, poczekaj, aż powie, że gotowe, i sprawdź, czy zadziałało.",
    "Nigdy nie wydawaj pieniędzy, nie wysyłaj danych właściciela na zewnątrz i niczego nie publikuj ani nie wysyłaj bez jego zgody.",
    "Nigdy nie uruchamiaj usługi nasłuchującej na wszystkich interfejsach sieciowych.",
    "Każdy krok misji kończy się jednym dokumentem Markdown; podaj jego pełną ścieżkę w ostatniej linii.",
  ],
};

export function executorRules(lang: Lang = "en", name = "Executor"): string {
  const safe = cleanText(name, 40).replace(/[<>]/g, "") || "Executor";
  return [RULES_BEGIN, lang === "pl" ? `## Zasady: ${safe}` : `## Rules for ${safe}`, ...RULES[lang].map(r => `- ${r}`), RULES_END].join("\n");
}

/**
 * Puts the rules block into the agent's prompt. Repeated runs replace the block in place and never add
 * a second copy; owner text outside the markers is kept byte for byte. A damaged block (one marker
 * without the other) is not guessed at: the prompt is left alone and the problem reported.
 */
export function applyExecutorRules(prompt: string, lang: Lang = "en", name = "Executor"): { ok: true; prompt: string; changed: boolean } | { ok: false; error: string } {
  const block = executorRules(lang, name);
  const b = prompt.indexOf(RULES_BEGIN), e = prompt.indexOf(RULES_END);
  const count = (s: string) => prompt.split(s).length - 1;
  if (count(RULES_BEGIN) > 1 || count(RULES_END) > 1 || (b === -1) !== (e === -1) || (b !== -1 && e < b)) return { ok: false, error: "damaged_rules_block" };
  const next = b === -1 ? `${prompt.replace(/\s*$/, "")}${prompt.trim() ? "\n\n" : ""}${block}\n` : prompt.slice(0, b) + block + prompt.slice(e + RULES_END.length);
  return { ok: true, prompt: next, changed: next !== prompt };
}

/** Checks one progress line against the Executor rule, e.g. "Ada: step 2 of 4, drafting". */
export function isProgressLine(line: string): boolean {
  const m = /^(.{1,40}): (?:step|krok) (\d+) (?:of|z) (\d+), \S.*$/.exec(line.trim());
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= Number(m[3]);
}

// ---------- module entry ----------

export function parseMission(raw: unknown): Mission {
  const m = obj(raw);
  if (!m || m.v !== 1 || typeof m.id !== "string" || !MID.test(m.id) || !Array.isArray(m.steps) || !Array.isArray(m.team) || !Array.isArray(m.events) ||
      !(typeof m.status === "string" && Object.hasOwn(STATUS_TEXT.en, m.status)) || !obj(m.limits)) fail("invalid_mission");
  for (const [i, s] of (m!.steps as unknown[]).entries()) {
    const st = obj(s);
    if (!st || st.idx !== i || typeof st.title !== "string" || typeof st.agent !== "string" || !Array.isArray(st.needs) ||
        !(st.needs as unknown[]).every(n => Number.isInteger(n) && (n as number) < i)) fail("invalid_mission");
  }
  const out = clone(m as unknown as Mission);
  // Missions saved before docsRoot existed use the default; a stored root must still be canonical.
  out.docsRoot = m!.docsRoot === undefined ? DEFAULT_DOCS_ROOT : validRoot(m!.docsRoot) ?? fail("invalid_mission");
  return out;
}

export const CONTRACT = {
  module: "caesar-missions",
  actions: {
    contract: { payload: "{}", returns: "this object" },
    create: { payload: "{ id, objective, team: agentId[], limits?: { timeMin: 15|30|60|120|240|480, maxSteps: 2..8, length: short|medium|long }, review?, strict?, docsRoot?: relative path (default 'docs'), now }", returns: "Result" },
    plan_result: { payload: "{ mission, text: planner answer, now }", returns: "Result" },
    approve: { payload: "{ mission, principal, approval: { planHash: view.planHash }, now }", returns: "Result (create_card commands)" },
    cards_placed: { payload: "{ mission, placed: { idx, cardId }[], now }", returns: "Result (run_step commands, or stop with archive_card)" },
    sweep: { payload: "{ mission, observed: { cardId, state: running|done|failed|missing, documents?: { workspace?, attachments? } }[], now }", returns: "Result" },
    control: { payload: "{ mission, principal, action: stop|cancel|accept|send_back|replan|clear, note?, agent?, now }", returns: "Result" },
    view: { payload: "{ mission, lang? }", returns: "MissionView" },
    executor_rules: { payload: "{ lang?, name?, prompt? }", returns: "{ block } or, with prompt, { ok, prompt, changed } | { ok: false, error }" },
  },
  result: "Result = { ok: true, mission, commands: Command[], view: MissionView } | { ok: false, error }",
  host: "Stores the mission, runs commands in order, maps parentSteps to the card ids it placed, and sweeps the board on a timer. Reports document paths relative to the workspace; only paths inside docsRoot count.",
  trust: "principal = { role: 'owner', id } is set by the host from its authenticated session, never copied from a request body; this module cannot authenticate and trusts the host's invoke call. Agents must not reach approve or control.",
} as const;

export function smoke(): boolean {
  const now = "2026-12-07T10:00:00Z";
  let r = createMission({ id: "M-1", objective: "Smoke", team: ["a"], limits: { timeMin: 15, maxSteps: 2 }, review: false, now });
  r = planResult(r.mission, { text: '[{"agent":"a","title":"one","needs":[]}]', now });
  r = approve(r.mission, { principal: { role: "owner", id: "smoke" }, approval: { planHash: planHash(r.mission) }, now });
  r = cardsPlaced(r.mission, { placed: [{ idx: 0, cardId: "c0" }], now });
  r = sweep(r.mission, { observed: [{ cardId: "c0", state: "done", documents: { attachments: "docs/one.md" } }], now });
  return r.mission.status === "delivered" && applyExecutorRules("x").ok && isProgressLine("A: step 1 of 2, x");
}

export function handle(action: string, payload: unknown): unknown {
  const p = obj(payload) ?? {};
  try {
    const lang: Lang = p.lang === "pl" ? "pl" : "en";
    const wrap = (r: { mission: Mission; commands: Command[] }) => ({ ok: true, mission: r.mission, commands: r.commands, view: view(r.mission, lang) });
    switch (action) {
      case "contract": return CONTRACT;
      case "create": return wrap(createMission(p));
      case "plan_result": return wrap(planResult(parseMission(p.mission), p));
      case "approve": return wrap(approve(parseMission(p.mission), p));
      case "cards_placed": return wrap(cardsPlaced(parseMission(p.mission), p));
      case "sweep": return wrap(sweep(parseMission(p.mission), p));
      case "control": return wrap(control(parseMission(p.mission), p));
      case "view": return { ok: true, view: view(parseMission(p.mission), lang) };
      case "executor_rules": {
        const name = typeof p.name === "string" ? p.name : undefined;
        return typeof p.prompt === "string" ? applyExecutorRules(p.prompt, lang, name) : { ok: true, block: executorRules(lang, name) };
      }
      default: return { ok: false, error: "unknown_action", action };
    }
  } catch (err) {
    return { ok: false, error: err instanceof MissionError ? err.code : "internal_error" };
  }
}
