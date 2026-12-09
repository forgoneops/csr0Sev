import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ModuleHost, SubprocessModuleSandboxRunner, sha256Hex, validateManifest } from "../../../core/modules/src/index.ts";
import {
  applyExecutorRules, approve, cardsPlaced, control, createMission, executorRules, handle, isProgressLine, MAX_STEP_ATTEMPTS,
  canonicalDocPath, parsePlan, planHash, planResult, RULES_BEGIN, smoke, sweep, view, type Command, type Mission,
} from "../src/index.ts";

const dir = resolve(import.meta.dir, "..");
const T = (min: number) => new Date(Date.parse("2026-12-07T10:00:00Z") + min * 60_000).toISOString();
const PLAN3 = 'Sure! Here is the plan:\n[{"agent":"ada","title":"Research","needs":[]},{"agent":"bo","title":"Draft","needs":[0]},{"agent":"ada","title":"Check","needs":[0,1]}]\nGood luck.';
const types = (c: Command[]) => c.map(x => x.type);
const OWNER = { role: "owner", id: "owner-1" };
/** What the host sends after the owner pressed Approve on the plan shown. */
const approval = (m: Mission) => ({ principal: OWNER, approval: { planHash: planHash(m) } });

function toRunning(opts: { review?: boolean; timeMin?: number; plan?: string } = {}) {
  let r = createMission({ id: "M-7", objective: "Write a market brief", team: ["ada", "bo"], limits: { timeMin: opts.timeMin ?? 60, maxSteps: 4, length: "short" }, review: opts.review ?? true, now: T(0) });
  r = planResult(r.mission, { text: opts.plan ?? PLAN3, now: T(1) });
  r = approve(r.mission, { ...approval(r.mission), now: T(2) });
  return cardsPlaced(r.mission, { placed: r.mission.steps.map(s => ({ idx: s.idx, cardId: `card-${s.idx}` })), now: T(2) });
}
const done = (cardId: string, where: "workspace" | "attachments" = "workspace") => ({ cardId, state: "done", documents: { [where]: `docs/${cardId}.md` } });

describe("manifest", () => {
  test("is valid and its checksum matches src/index.ts (re-run sha256sum src/index.ts after editing it)", async () => {
    const m = validateManifest(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")));
    expect(m).toMatchObject({ id: "caesar-missions", entry: "src/index.ts", grants: ["ui:panel"] });
    expect(m.sha256).toBe(sha256Hex(await readFile(join(dir, "src/index.ts"))));
  });
});

describe("plan", () => {
  test("create validates limits and team, then asks the planner", () => {
    const r = createMission({ id: "M-1", objective: "Goal", team: ["ada"], now: T(0) });
    expect(r.mission).toMatchObject({ status: "planning", limits: { timeMin: 60, maxSteps: 5, length: "medium" }, review: true, strict: false });
    expect(types(r.commands)).toEqual(["ask_planner"]);
    for (const bad of [{ limits: { timeMin: 45 } }, { limits: { maxSteps: 9 } }, { limits: { length: "toString" } }, { team: [] }, { team: ["ok", "bad id!"] }, { objective: "  " }, { id: "../x" }]) {
      expect(handle("create", { id: "M-1", objective: "Goal", team: ["ada"], now: T(0), ...bad })).toMatchObject({ ok: false });
    }
  });

  test("reads the JSON list out of chatter; needs only point backwards; step limit holds", () => {
    const p = parsePlan(PLAN3, { team: ["ada", "bo"], strict: true, limits: { timeMin: 60, maxSteps: 4, length: "short" } });
    expect(p.ok && p.steps.map(s => [s.title, s.agent, s.needs])).toEqual([["Research", "ada", []], ["Draft", "bo", [0]], ["Check", "ada", [0, 1]]]);
    const lim = { team: ["ada"], strict: true, limits: { timeMin: 60, maxSteps: 2, length: "short" as const } };
    expect(parsePlan('[{"agent":"ada","title":"a","needs":[1]},{"agent":"ada","title":"b","needs":[0]}]', lim)).toMatchObject({ ok: false, reason: "step 0 waits for a step that is not before it" });
    expect(parsePlan('[{"agent":"ada","title":"a"},{"agent":"ada","title":"b"},{"agent":"ada","title":"c"}]', lim)).toMatchObject({ ok: false });
    expect(parsePlan('[{"agent":"zz","title":"a"}]', lim)).toMatchObject({ ok: false, reason: "step 0 names 'zz', who is not on the picked team" });
    const loose = parsePlan('[{"agent":"zz","title":"a"}]', { ...lim, strict: false });
    expect(loose.ok && [loose.steps[0]!.agent, loose.notes[0]]).toEqual(["ada", "Step 0 named 'zz'; given to ada instead."]);
  });

  test("an unreadable plan is asked for twice; then strict stops with no card, loose falls back to one step", () => {
    const start = (strict: boolean) => createMission({ id: "M-2", objective: "Goal", team: ["ada"], strict, now: T(0) }).mission;
    let r = planResult(start(true), { text: "Hermes v1.2 banner\nI think we should...", now: T(1) });
    expect(r.mission.status).toBe("planning");
    expect(r.commands).toMatchObject([{ type: "ask_planner", attempt: 2 }]);
    const strict = planResult(r.mission, { text: "still no list", now: T(2) });
    expect(strict.mission).toMatchObject({ status: "stopped", error: "No usable plan after two answers (no list of steps in the answer)." });
    expect(types(strict.commands)).toEqual(["notify_owner"]); // nothing placed, nothing run
    r = planResult(planResult(start(false), { text: "?", now: T(1) }).mission, { text: "?", now: T(2) });
    expect(r.mission.status).toBe("awaiting_approval");
    expect(r.mission.steps.map(s => [s.title, s.agent])).toEqual([["Goal", "ada"]]);
  });
});

describe("A-050 approval, cards and dispatcher", () => {
  test("an unapproved mission cannot start", () => {
    const r = planResult(createMission({ id: "M-3", objective: "Goal", team: ["ada"], now: T(0) }).mission, { text: PLAN3.replaceAll("bo", "ada"), now: T(1) });
    expect(r.mission.status).toBe("awaiting_approval");
    expect(() => approve(r.mission, { now: T(2) })).toThrow("owner_principal_required");
    expect(() => cardsPlaced(r.mission, { placed: [{ idx: 0, cardId: "c" }], now: T(2) })).toThrow("not_placing");
    expect(sweep(r.mission, { observed: [done("c")], now: T(3) }).commands).toEqual([]);
    expect(handle("approve", { mission: r.mission, now: T(2) })).toEqual({ ok: false, error: "owner_principal_required" });
  });

  test("approval places one card per step with its parents and a brief that demands a document", () => {
    let r = planResult(createMission({ id: "M-4", objective: "Goal", team: ["ada", "bo"], limits: { timeMin: 60, maxSteps: 4, length: "long" }, now: T(0) }).mission, { text: PLAN3, now: T(1) });
    r = approve(r.mission, { ...approval(r.mission), now: T(2) });
    expect(r.mission.status).toBe("placing");
    const cards = r.commands.filter(c => c.type === "create_card") as Extract<Command, { type: "create_card" }>[];
    expect(cards.map(c => [c.stepIdx, c.agent, c.parentSteps])).toEqual([[0, "ada", []], [1, "bo", [0]], [2, "ada", [0, 1]]]);
    expect(cards[0]!.brief).toContain("exactly one Markdown document");
    expect(cards[0]!.brief).toContain("2000 or more words");
    expect(cards[0]!.brief).toContain("about 20 minutes");
    expect(cards[0]!.brief).toContain("A step without a document is not done.");
  });

  test("if one card cannot be placed, nothing starts and placed cards are archived", () => {
    let r = planResult(createMission({ id: "M-5", objective: "Goal", team: ["ada", "bo"], limits: { maxSteps: 4 }, now: T(0) }).mission, { text: PLAN3, now: T(1) });
    r = approve(r.mission, { ...approval(r.mission), now: T(2) });
    r = cardsPlaced(r.mission, { placed: [{ idx: 0, cardId: "card-0" }, { idx: 1, cardId: "" }], now: T(3) });
    expect(r.mission.status).toBe("stopped");
    expect(r.mission.error).toContain("step 2, 3");
    expect(types(r.commands)).toEqual(["archive_card", "notify_owner"]);
    expect(r.commands.some(c => c.type === "run_step")).toBe(false);
  });

  test("the dispatcher starts only steps whose needs are done; parallel-ready steps start together", () => {
    let r = toRunning();
    expect(r.commands).toEqual([{ type: "run_step", stepIdx: 0, cardId: "card-0", attempt: 1 }]);
    r = sweep(r.mission, { observed: [done("card-0")], now: T(10) });
    expect(r.commands.map(c => c.type === "run_step" && c.stepIdx)).toEqual([1]);
    expect(view(r.mission).cards[2]!.blockedBy).toEqual([1]);
    const fan = toRunning({ plan: '[{"agent":"ada","title":"a"},{"agent":"bo","title":"b"},{"agent":"ada","title":"c","needs":[0,1]}]' });
    expect(fan.commands.map(c => c.type === "run_step" && c.stepIdx)).toEqual([0, 1]);
  });
});

describe("A-051 sweep: every step delivers a document", () => {
  test("a document found in either place counts; the same observation twice changes nothing", () => {
    let r = toRunning();
    r = sweep(r.mission, { observed: [done("card-0", "attachments")], now: T(10) });
    expect(r.mission.steps[0]).toMatchObject({ status: "done", document: "docs/card-0.md" });
    const again = sweep(r.mission, { observed: [done("card-0", "attachments")], now: T(10) });
    expect(again.mission.steps).toEqual(r.mission.steps);
    expect(again.commands).toEqual([]);
  });

  test("a step without a document is not done: retried, then the mission stops instead of delivering with holes", () => {
    let r = toRunning();
    for (let attempt = 1; attempt < MAX_STEP_ATTEMPTS; attempt++) {
      r = sweep(r.mission, { observed: [{ cardId: "card-0", state: "done" }], now: T(attempt * 5) });
      expect(r.commands).toEqual([{ type: "run_step", stepIdx: 0, cardId: "card-0", attempt: attempt + 1 }]);
    }
    r = sweep(r.mission, { observed: [{ cardId: "card-0", state: "done", documents: { workspace: "../../etc/passwd" } }], now: T(20) });
    expect(r.mission).toMatchObject({ status: "stopped", error: "Stopped between steps: step 1 finished without a document." });
    expect(r.mission.steps.map(s => s.status)).toEqual(["failed", "cancelled", "cancelled"]);
    expect(types(r.commands)).toEqual(["archive_card", "archive_card", "archive_card", "notify_owner"]);
  });

  test("a card that vanished from the board stops the mission without a retry", () => {
    const r = sweep(toRunning().mission, { observed: [{ cardId: "card-0", state: "missing" }], now: T(5) });
    expect(r.mission.status).toBe("stopped");
    expect(r.mission.steps[0]!.attempts).toBe(1);
  });

  test("progress and cycle time are visible; time counts only while a step works", () => {
    let r = toRunning({ review: false });
    r = sweep(r.mission, { observed: [done("card-0")], now: T(12) });
    expect(view(r.mission).progress).toEqual({ done: 1, total: 3, percent: 33 });
    r = sweep(r.mission, { observed: [done("card-1")], now: T(30) });
    r = sweep(r.mission, { observed: [done("card-2")], now: T(40) });
    const v = view(r.mission);
    expect(v).toMatchObject({ status: "delivered", progress: { done: 3, total: 3, percent: 100 }, workMinutes: 38, cycleMinutes: 38 });
    expect(r.commands.find(c => c.type === "file_document")).toEqual({ type: "file_document", missionId: "M-7", title: "Write a market brief", documents: [0, 1, 2].map(i => ({ stepIdx: i, path: `docs/card-${i}.md` })) });
  });
});

describe("stop, time limit and review", () => {
  test("stop lands between steps: the running step finishes, nothing new starts", () => {
    let r = toRunning();
    r = control(r.mission, { principal: OWNER, action: "stop", now: T(3) });
    expect(r.mission.status).toBe("running");
    expect(view(r.mission).actions).not.toContain("replan");
    r = sweep(r.mission, { observed: [done("card-0")], now: T(8) });
    expect(r.mission).toMatchObject({ status: "stopped", error: "Stopped between steps: owner pressed Stop." });
    expect(r.mission.steps.map(s => s.status)).toEqual(["done", "cancelled", "cancelled"]);
    expect(r.commands.some(c => c.type === "run_step")).toBe(false);
    expect(r.commands.filter(c => c.type === "archive_card").map(c => c.type === "archive_card" && c.stepIdx)).toEqual([1, 2]);
  });

  test("the time limit is working time and also stops between steps", () => {
    let r = toRunning({ timeMin: 15 });
    r = sweep(r.mission, { observed: [{ cardId: "card-0", state: "running" }], now: T(14) });
    expect(r.mission.status).toBe("running");
    r = sweep(r.mission, { observed: [done("card-0")], now: T(18) });
    expect(r.mission).toMatchObject({ status: "stopped", error: "Stopped between steps: time limit of 15 minutes reached." });
  });

  test("send back runs ONE new revision step; finished steps are never run again", () => {
    let r = toRunning();
    for (const [i, at] of [[0, 5], [1, 10], [2, 15]] as const) r = sweep(r.mission, { observed: [done(`card-${i}`)], now: T(at) });
    expect(r.mission.status).toBe("review");
    expect(types(r.commands)).toEqual(["notify_owner"]);
    expect(() => control(r.mission, { principal: OWNER, action: "send_back", note: "x", agent: "zz", now: T(16) })).toThrow("agent_not_on_team");
    expect(() => control(r.mission, { principal: OWNER, action: "send_back", now: T(16) })).toThrow("note_required");
    r = control(r.mission, { principal: OWNER, action: "send_back", note: "Add prices for 2027", now: T(16) });
    expect(r.commands).toHaveLength(1);
    expect(r.commands[0]).toMatchObject({ type: "create_card", stepIdx: 3, agent: "ada", parentSteps: [] });
    expect((r.commands[0] as Extract<Command, { type: "create_card" }>).brief).toContain("Owner's note: Add prices for 2027");
    r = cardsPlaced(r.mission, { placed: [{ idx: 3, cardId: "card-3" }], now: T(17) });
    expect(r.commands).toEqual([{ type: "run_step", stepIdx: 3, cardId: "card-3", attempt: 1 }]);
    r = sweep(r.mission, { observed: [done("card-3"), done("card-0")], now: T(25) });
    expect(r.mission.status).toBe("review");
    expect(r.mission.steps.map(s => s.attempts)).toEqual([1, 1, 1, 1]);
    r = control(r.mission, { principal: OWNER, action: "accept", now: T(26) });
    expect(r.mission.status).toBe("delivered");
    expect(() => control(r.mission, { principal: OWNER, action: "accept", now: T(27) })).toThrow("not_in_review");
  });

  test("replan archives unfinished cards and plans again; cancel and clear", () => {
    let r = toRunning();
    expect(() => control(r.mission, { principal: OWNER, action: "replan", now: T(3) })).toThrow("step_running_stop_first");
    r = sweep(control(r.mission, { principal: OWNER, action: "stop", now: T(3) }).mission, { observed: [done("card-0")], now: T(5) });
    r = control(r.mission, { principal: OWNER, action: "replan", now: T(6) });
    expect(r.mission).toMatchObject({ status: "planning", steps: [], error: null });
    expect(types(r.commands)).toEqual(["ask_planner"]); // archives already happened at stop
    const c = control(toRunning().mission, { principal: OWNER, action: "cancel", now: T(4) });
    expect(c.mission.status).toBe("cancelled");
    expect(types(c.commands)).toEqual(["archive_card", "archive_card", "archive_card"]);
    expect(() => control(c.mission, { principal: OWNER, action: "cancel", now: T(5) })).toThrow("already_finished");
    expect(() => control(toRunning().mission, { principal: OWNER, action: "clear", now: T(5) })).toThrow("not_finished");
    const cleared = control(c.mission, { principal: OWNER, action: "clear", now: T(5) }).mission;
    expect(view(cleared)).toMatchObject({ cleared: true, actions: [] });
  });

  test("the card view speaks Polish too", () => {
    const v = view(toRunning().mission, "pl");
    expect(v.statusText).toBe("W toku");
    expect(v.cards.map(c => c.status)).toEqual(["running", "pending", "pending"]);
  });
});

describe("Executor rules", () => {
  test("one managed block: repeated sync adds no second copy and keeps owner edits", () => {
    const owners = "You are Executor.\n\nMy own note: call me Ex.\n";
    const once = applyExecutorRules(owners);
    expect(once.ok && once.changed).toBe(true);
    const text = once.ok ? once.prompt : "";
    expect(text.startsWith(owners.trimEnd())).toBe(true);
    const twice = applyExecutorRules(text);
    expect(twice).toEqual({ ok: true, prompt: text, changed: false });
    const edited = text.replace("My own note", "My edited note") + "\nAfter the block.\n";
    const pl = applyExecutorRules(edited, "pl", "Ex");
    expect(pl.ok && pl.prompt.split(RULES_BEGIN).length).toBe(2);
    expect(pl.ok && pl.prompt).toContain("My edited note");
    expect(pl.ok && pl.prompt.endsWith("\nAfter the block.\n")).toBe(true);
    expect(pl.ok && pl.prompt).toContain("## Zasady: Ex");
    expect(applyExecutorRules(`${text}\n${RULES_BEGIN}`)).toEqual({ ok: false, error: "damaged_rules_block" });
    expect(applyExecutorRules(text.replace(RULES_BEGIN, ""))).toEqual({ ok: false, error: "damaged_rules_block" });
  });

  test("the rules cover plan-first, progress lines, money and outside data, and the step document", () => {
    const en = executorRules();
    for (const s of ["plan before you act", "step X of Y", "Never spend money", "without the owner's yes", "Markdown document"]) expect(en).toContain(s);
    expect(en).not.toContain("—");
    expect(executorRules("pl")).not.toContain("Never");
    expect(isProgressLine("Ada: step 2 of 4, drafting the summary")).toBe(true);
    expect(isProgressLine("Ada: krok 1 z 3, szukam źródeł")).toBe(true);
    expect(isProgressLine("Ada: step 5 of 4, oops")).toBe(false);
    expect(isProgressLine("working on it")).toBe(false);
  });
});

describe("module entry", () => {
  test("bad input is an error result, never a throw", () => {
    expect(handle("sweep", { mission: { v: 1, id: "M-1", status: "toString", steps: [], team: [], events: [], limits: {} }, now: T(0) })).toEqual({ ok: false, error: "invalid_mission" });
    expect(handle("sweep", { mission: null })).toEqual({ ok: false, error: "invalid_mission" });
    const m = toRunning().mission;
    expect(handle("sweep", { mission: { ...m, steps: [{ ...m.steps[0], needs: [5] }] }, now: T(1) })).toEqual({ ok: false, error: "invalid_mission" });
    expect(handle("sweep", { mission: m, now: "not a time" })).toEqual({ ok: false, error: "invalid_time" });
    expect(handle("nope", {})).toEqual({ ok: false, error: "unknown_action", action: "nope" });
    expect(smoke()).toBe(true);
  });
});

describe("in the real sandbox", () => {
  let tmp = "", host: ModuleHost;
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), "caesar-missions-"));
    host = new ModuleHost({ stateFile: join(tmp, "modules.json"), runner: new SubprocessModuleSandboxRunner({ timeoutMs: 10_000 }) });
  });
  afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });

  test("installs (smoke passes) and runs a mission end to end through the host", async () => {
    expect((await host.install(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")), dir)).ok).toBe(true);
    const call = async (action: string, payload: Record<string, unknown>) => {
      const r = await host.invoke("caesar-missions", action, payload, "ui:panel");
      expect(r.ok).toBe(true);
      const res = (r as { result: any }).result;
      expect(res.ok).toBe(true);
      return res;
    };
    let r = await call("create", { id: "M-9", objective: "Brief", team: ["ada"], review: false, now: T(0) });
    r = await call("plan_result", { mission: r.mission, text: '[{"agent":"ada","title":"one"}]', now: T(1) });
    const forged = await host.invoke("caesar-missions", "approve", { mission: r.mission, approval: { by: "owner", planHash: r.view.planHash }, now: T(2) });
    expect(forged).toMatchObject({ ok: true, result: { ok: false, error: "owner_principal_required" } }); // refused, module still enabled
    r = await call("approve", { mission: r.mission, principal: OWNER, approval: { planHash: r.view.planHash }, now: T(2) });
    r = await call("cards_placed", { mission: r.mission, placed: [{ idx: 0, cardId: "k1" }], now: T(2) });
    r = await call("sweep", { mission: r.mission, observed: [done("k1")], now: T(9), lang: "pl" });
    expect(r.view).toMatchObject({ status: "delivered", statusText: "Dostarczona", workMinutes: 7 });
    expect((await call("executor_rules", { prompt: "Hi" })).prompt).toContain(RULES_BEGIN);
    expect(host.get("caesar-missions")!.status).toBe("enabled");
  }, 60_000);
});

describe("security follow-up (review findings)", () => {
  test("forged approval: approval.by='owner' is not identity; non-owner principals and stale plans are refused", () => {
    const r = planResult(createMission({ id: "M-20", objective: "Goal", team: ["ada", "bo"], limits: { maxSteps: 4 }, now: T(0) }).mission, { text: PLAN3, now: T(1) });
    const hash = planHash(r.mission);
    const tries: [Record<string, unknown>, string][] = [
      [{ approval: { by: "owner" } }, "owner_principal_required"],
      [{ approval: { by: "owner", planHash: hash } }, "owner_principal_required"],
      [{ approval: { by: "owner", planHash: hash, principal: OWNER } }, "owner_principal_required"], // identity only counts at top level
      [{ principal: { role: "agent", id: "ada" }, approval: { planHash: hash } }, "owner_principal_required"],
      [{ principal: { role: "owner" }, approval: { planHash: hash } }, "owner_principal_required"],
      [{ principal: { role: "owner", id: "../x" }, approval: { planHash: hash } }, "owner_principal_required"],
      [{ principal: "owner", approval: { planHash: hash } }, "owner_principal_required"],
      [{ principal: OWNER }, "approval_does_not_match_plan"],
      [{ principal: OWNER, approval: { planHash: "0".repeat(64) } }, "approval_does_not_match_plan"],
    ];
    for (const [extra, code] of tries) {
      expect(handle("approve", { mission: r.mission, ...extra, now: T(2) })).toEqual({ ok: false, error: code });
    }
    // A plan swapped after the owner looked: the old hash no longer approves it.
    const swapped = { ...r.mission, steps: r.mission.steps.map((s, i) => (i === 1 ? { ...s, agent: "ada" } : s)) };
    expect(handle("approve", { mission: swapped, principal: OWNER, approval: { planHash: hash }, now: T(2) })).toEqual({ ok: false, error: "approval_does_not_match_plan" });
    expect(view(r.mission).planHash).toBe(hash);
    expect(view(toRunning().mission).planHash).toBeNull();
    const ok = handle("approve", { mission: r.mission, principal: OWNER, approval: { planHash: hash }, now: T(2) }) as { ok: boolean; mission: Mission };
    expect(ok.ok).toBe(true);
    expect(ok.mission.events.at(-1)!.text).toBe("Plan approved by owner-1.");
  });

  test("every owner control needs the host's owner principal", () => {
    const m = toRunning().mission;
    for (const action of ["stop", "cancel", "replan", "accept", "send_back", "clear"]) {
      expect(handle("control", { mission: m, action, note: "x", now: T(3) })).toEqual({ ok: false, error: "owner_principal_required" });
      expect(handle("control", { mission: m, action, note: "x", principal: { role: "agent", id: "ada" }, now: T(3) })).toEqual({ ok: false, error: "owner_principal_required" });
    }
  });

  test("duplicate card ids are refused and change nothing", () => {
    let r = planResult(createMission({ id: "M-21", objective: "Goal", team: ["ada", "bo"], limits: { maxSteps: 4 }, now: T(0) }).mission, { text: PLAN3, now: T(1) });
    r = approve(r.mission, { ...approval(r.mission), now: T(2) });
    const placing = r.mission;
    for (const placed of [
      [{ idx: 0, cardId: "c" }, { idx: 1, cardId: "c" }, { idx: 2, cardId: "d" }],
      [{ idx: 0, cardId: "c" }, { idx: 0, cardId: "d" }, { idx: 1, cardId: "e" }, { idx: 2, cardId: "f" }],
    ]) {
      expect(handle("cards_placed", { mission: placing, placed, now: T(3) })).toEqual({ ok: false, error: "duplicate_card_id" });
    }
    // A revision card may not reuse a card id an earlier step holds.
    let rv = toRunning();
    for (const [i, at] of [[0, 5], [1, 10], [2, 15]] as const) rv = sweep(rv.mission, { observed: [done(`card-${i}`)], now: T(at) });
    rv = control(rv.mission, { principal: OWNER, action: "send_back", note: "fix", now: T(16) });
    expect(handle("cards_placed", { mission: rv.mission, placed: [{ idx: 3, cardId: "card-0" }], now: T(17) })).toEqual({ ok: false, error: "duplicate_card_id" });
    expect(rv.mission.status).toBe("placing");
    expect((handle("cards_placed", { mission: rv.mission, placed: [{ idx: 3, cardId: "card-3" }], now: T(17) }) as { ok: boolean }).ok).toBe(true);
  });

  test("traversal: absolute, drive-qualified, UNC, stream and '..' paths never count as a document", () => {
    const bad = ["/etc/passwd", "/home/u/docs/a.md", "\\server\\share\\a.md", "\\docs\\a.md", "C:\\docs\\a.md", "C:docs/a.md", "c:/docs/a.md",
      "docs/../etc/passwd", "docs/sub/../../x.md", "docs\\..\\..\\x", "docs/a.md:secret", "docs/...", "docs/ a.md", "docs/a\u0000.md",
      "other/a.md", "docs", "docs/", "", "x".repeat(501)];
    for (const p of bad) expect({ p, got: canonicalDocPath(p, "docs") }).toEqual({ p, got: null });
    expect(canonicalDocPath("docs\\sub//./b.md", "docs")).toBe("docs/sub/b.md");
    expect(canonicalDocPath("./docs/a.md", "docs")).toBe("docs/a.md");

    for (const path of ["../../etc/passwd", "/etc/passwd", "C:\\Windows\\win.ini", "docs/../../etc/passwd"]) {
      const r = sweep(toRunning().mission, { observed: [{ cardId: "card-0", state: "done", documents: { workspace: path, attachments: path } }], now: T(5) });
      expect(r.mission.steps[0]).toMatchObject({ status: "running", attempts: 2 }); // not done: retried instead
      expect(r.mission.steps[0]!.document).toBeNull();
    }
    // The stored path is the canonical one.
    const ok = sweep(toRunning().mission, { observed: [{ cardId: "card-0", state: "done", documents: { workspace: "../x", attachments: "docs\\out//a.md" } }], now: T(5) });
    expect(ok.mission.steps[0]).toMatchObject({ status: "done", document: "docs/out/a.md" });
  });

  test("documents root: custom roots must be canonical; stored missions are re-checked", () => {
    const m = createMission({ id: "M-22", objective: "Goal", team: ["ada"], docsRoot: "workspace/missions", now: T(0) }).mission;
    expect(m.docsRoot).toBe("workspace/missions");
    expect(canonicalDocPath("workspace/missions/a.md", m.docsRoot)).toBe("workspace/missions/a.md");
    expect(canonicalDocPath("docs/a.md", m.docsRoot)).toBeNull();
    for (const docsRoot of ["/abs", "../up", "C:\\x", "a/../b", "", 5]) {
      expect(handle("create", { id: "M-23", objective: "Goal", team: ["ada"], docsRoot, now: T(0) })).toEqual({ ok: false, error: "invalid_docs_root" });
    }
    const stored = toRunning().mission;
    expect(handle("view", { mission: { ...stored, docsRoot: "/" } })).toEqual({ ok: false, error: "invalid_mission" });
    const legacy: Record<string, unknown> = { ...stored };
    delete legacy.docsRoot;
    expect((handle("view", { mission: legacy }) as { ok: boolean }).ok).toBe(true);
  });
});
