import { describe, expect, test } from "bun:test";
import { CONTRACT, handle, isProgressLine, planHash, smoke, type Mission } from "../../../modules/caesar-missions/src/index.ts";

const at = (minute: number) => new Date(Date.parse("2026-12-07T10:00:00Z") + minute * 60_000).toISOString();
const plan = '[{"agent":"ada","title":"Research sources","needs":[]},{"agent":"bo","title":"Write report","needs":[0]}]';
const OWNER = { role: "owner", id: "slice7-owner" };
const ownerApproval = (mission: Mission) => ({ principal: OWNER, approval: { planHash: planHash(mission) } });

describe("caesar-missions module integration contract", () => {
  test("the host can carry state through plan, owner approval, dependency dispatch, review, revision and delivery", () => {
    expect(CONTRACT.module).toBe("caesar-missions");
    expect(smoke()).toBe(true);
    let mission: Mission;
    let result = handle("create", { id: "S7-MISSION", objective: "Prepare sourced market report", team: ["ada", "bo"], limits: { timeMin: 60, maxSteps: 4, length: "short" }, now: at(0) }) as any;
    expect(result).toMatchObject({ ok: true, mission: { status: "planning" }, commands: [{ type: "ask_planner" }] });
    mission = result.mission;

    result = handle("plan_result", { mission, text: plan, now: at(1) }) as any;
    mission = result.mission;
    expect(result).toMatchObject({ ok: true, mission: { status: "awaiting_approval" }, commands: [{ type: "notify_owner", reason: "plan_ready" }] });
    expect(result.view.actions).toContain("approve");
    expect((handle("approve", { mission, approval: { by: "agent" }, now: at(2) }) as any)).toMatchObject({ ok: false, error: "owner_principal_required" });

    result = handle("approve", { mission, ...ownerApproval(mission), now: at(2) }) as any;
    mission = result.mission;
    const cards = result.commands.filter((command: any) => command.type === "create_card");
    expect(cards.map((card: any) => [card.stepIdx, card.parentSteps])).toEqual([[0, []], [1, [0]]]);
    expect(cards[0].brief).toContain("Do not spend money");

    result = handle("cards_placed", { mission, placed: cards.map((card: any) => ({ idx: card.stepIdx, cardId: `s7-card-${card.stepIdx}` })), now: at(3) }) as any;
    mission = result.mission;
    expect(result).toMatchObject({ mission: { status: "running" }, commands: [{ type: "run_step", stepIdx: 0, attempt: 1 }] });

    result = handle("sweep", { mission, observed: [{ cardId: "s7-card-0", state: "done", documents: { attachments: "docs/research.md" } }], now: at(8) }) as any;
    mission = result.mission;
    expect(result.commands).toEqual([{ type: "run_step", stepIdx: 1, cardId: "s7-card-1", attempt: 1 }]);
    expect(result.view.cards[1].blockedBy).toEqual([]);

    result = handle("sweep", { mission, observed: [{ cardId: "s7-card-1", state: "done", documents: { workspace: "docs/reports/market.md" } }], now: at(15) }) as any;
    mission = result.mission;
    expect(result).toMatchObject({ mission: { status: "review" }, view: { progress: { done: 2, total: 2, percent: 100 }, actions: expect.arrayContaining(["accept", "send_back"]) } });
    result = handle("control", { mission, principal: OWNER, action: "send_back", note: "Add the source date", now: at(16) }) as any;
    mission = result.mission;
    expect(result).toMatchObject({ mission: { status: "placing" }, commands: [{ type: "create_card", stepIdx: 2, agent: "bo" }] });
    expect(result.commands[0].brief).toContain("Owner's note: Add the source date");

    result = handle("cards_placed", { mission, placed: [{ idx: 2, cardId: "s7-revision" }], now: at(17) }) as any;
    mission = result.mission;
    result = handle("sweep", { mission, observed: [{ cardId: "s7-revision", state: "done", documents: { workspace: "docs/reports/market-revised.md" } }], now: at(20) }) as any;
    mission = result.mission;
    expect(result.mission.status).toBe("review");
    result = handle("control", { mission, principal: OWNER, action: "accept", now: at(21) }) as any;
    expect(result).toMatchObject({
      mission: { status: "delivered" },
      view: { statusText: "Delivered", actions: ["clear"] },
    });
    expect(result.commands.find((command: any) => command.type === "file_document")).toMatchObject({
      missionId: "S7-MISSION",
      documents: [
        { stepIdx: 0, path: "docs/research.md" },
        { stepIdx: 1, path: "docs/reports/market.md" },
        { stepIdx: 2, path: "docs/reports/market-revised.md" },
      ],
    });
    expect(result.commands.some((command: any) => command.type === "notify_owner" && command.reason === "delivered")).toBe(true);
  });

  test("a missing or unsafe document cannot count as delivered and a running stop lands between steps", () => {
    let result = handle("create", { id: "STOP-1", objective: "Do work", team: ["ada"], now: at(0) }) as any;
    result = handle("plan_result", { mission: result.mission, text: '[{"agent":"ada","title":"One","needs":[]}]', now: at(1) }) as any;
    result = handle("approve", { mission: result.mission, ...ownerApproval(result.mission), now: at(2) }) as any;
    result = handle("cards_placed", { mission: result.mission, placed: [{ idx: 0, cardId: "stop-card" }], now: at(3) }) as any;
    result = handle("sweep", { mission: result.mission, observed: [{ cardId: "stop-card", state: "done", documents: { workspace: "../../etc/shadow" } }], now: at(4) }) as any;
    expect(result).toMatchObject({ mission: { status: "running", steps: [{ status: "running", attempts: 2 }] }, commands: [{ type: "run_step", cardId: "stop-card", stepIdx: 0, attempt: 2 }] });
    result = handle("control", { mission: result.mission, principal: OWNER, action: "stop", now: at(5) }) as any;
    expect(result.mission.stopRequested).toBe("owner pressed Stop");
    result = handle("sweep", { mission: result.mission, observed: [{ cardId: "stop-card", state: "done", documents: { workspace: "docs/valid.md" } }], now: at(6) }) as any;
    expect(result.mission.status).toBe("stopped");
    expect(result.commands.map((command: any) => command.type)).toEqual(["notify_owner"]);
    expect(result.commands.some((command: any) => command.type === "file_document")).toBe(false);
  });

  test("unknown and malformed requests return stable errors; Polish view and progress line contract work", () => {
    expect(handle("not-an-action", {})).toMatchObject({ ok: false, error: "unknown_action", action: "not-an-action" });
    expect(handle("create", { id: "bad/id", objective: "x", team: ["ada"], now: at(0) })).toMatchObject({ ok: false, error: "invalid_id" });
    expect(isProgressLine("Ada: step 2 of 3, collecting sources")).toBe(true);
    expect(isProgressLine("Ada: step 4 of 3, collecting sources")).toBe(false);
    const created = handle("create", { id: "PL-1", objective: "Cel", team: ["ada"], now: at(0) }) as any;
    const pl = handle("view", { mission: created.mission, lang: "pl" }) as any;
    expect(pl.view.statusText).toBe("Planowanie");
  });
});
