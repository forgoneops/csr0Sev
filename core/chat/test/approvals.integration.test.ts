import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalInbox } from "../src/approvals.ts";
import { ChatStore } from "../src/store.ts";

let tempDir = "";

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

async function createInbox() {
  tempDir = await mkdtemp(join(tmpdir(), "caesar-approval-integration-"));
  const filePath = join(tempDir, "chat-state.json");
  const store = new ChatStore({ filePath });
  await store.load();
  return { filePath, store, inbox: new ApprovalInbox({ store }) };
}

function request(toolName: string, payload: Record<string, unknown> = {}) {
  return {
    sessionId: "session-1",
    turnId: "turn-1",
    connectorId: "hermes" as const,
    toolName,
    actionSummary: `Run ${toolName}`,
    payload,
  };
}

describe("ApprovalInbox integration (A-040, A-041)", () => {
  test("keeps submitted approvals pending and restricts decisions to the owner", async () => {
    const { inbox } = await createInbox();
    const first = await inbox.submit(request("git_push", { branch: "feature/a" }));
    const second = await inbox.submit(request("send_email", { to: "owner@example.test" }));
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("unlocked approval requests should be queued");

    expect(inbox.listApprovals("pending").map((item) => item.id)).toEqual([second.item.id, first.item.id]);

    const agentDecision = await inbox.decide({ id: first.item.id, callerRole: "agent", action: "approve" });
    expect(agentDecision).toMatchObject({ ok: false, status: 403, code: "agent_cannot_decide" });
    expect(inbox.listApprovals("pending").map((item) => item.id)).toEqual([second.item.id, first.item.id]);

    const ownerDecision = await inbox.decide({ id: first.item.id, callerRole: "owner", action: "approve", scope: "once" });
    expect(ownerDecision.ok).toBe(true);
    expect(inbox.listApprovals("pending").map((item) => item.id)).toEqual([second.item.id]);
    expect(inbox.listApprovals().find((item) => item.id === first.item.id)).toMatchObject({
      status: "approved",
      decisionScope: "once",
      decidedBy: "owner",
    });
    expect(inbox.listRules()).toHaveLength(0);
  });

  test("refuses locked tools through direct and indirect invocations without queueing them", async () => {
    const { inbox } = await createInbox();
    expect(await inbox.setLockedTools(["delete_file", " delete_file "])).toEqual(["delete_file"]);

    const direct = await inbox.submit(request("DELETE_FILE", { path: "/tmp/data" }));
    const indirect = await inbox.submit(request("bash", { parts: ["delete", "_", "file"] }));
    expect(direct).toMatchObject({ ok: false, code: "tool_locked" });
    expect(indirect).toMatchObject({ ok: false, code: "tool_locked" });
    expect(inbox.listApprovals()).toEqual([]);
    expect(inbox.listLockedTools()).toEqual(["delete_file"]);
  });

  test("persists pending approvals, locked tools, and owner-created always rules across store reload", async () => {
    const { filePath, inbox } = await createInbox();
    await inbox.setLockedTools(["delete_file"]);
    const submitted = await inbox.submit(request("git_push", { branch: "feature/b" }));
    if (!submitted.ok) throw new Error("git_push should not be locked");

    const restartedStore = new ChatStore({ filePath });
    await restartedStore.load();
    const restartedInbox = new ApprovalInbox({ store: restartedStore });
    expect(restartedInbox.listApprovals("pending")).toMatchObject([
      { id: submitted.item.id, status: "pending", payload: { branch: "feature/b" } },
    ]);
    expect(restartedInbox.listLockedTools()).toEqual(["delete_file"]);

    const decision = await restartedInbox.decide({
      id: submitted.item.id,
      callerRole: "owner",
      action: "approve",
      scope: "always",
    });
    expect(decision.ok).toBe(true);
    expect(restartedInbox.listRules()).toMatchObject([
      { connectorId: "hermes", toolName: "git_push", effect: "allow" },
    ]);

    const afterDecisionStore = new ChatStore({ filePath });
    await afterDecisionStore.load();
    const afterDecisionInbox = new ApprovalInbox({ store: afterDecisionStore });
    expect(afterDecisionInbox.hasAlwaysAllowRule("hermes", "GIT-PUSH")).toBe(true);
    expect(afterDecisionInbox.listApprovals()).toMatchObject([
      { id: submitted.item.id, status: "approved", decisionScope: "always", decidedBy: "owner" },
    ]);

    const repeated = await afterDecisionInbox.submit(request("GIT-PUSH", { branch: "feature/c" }));
    expect(repeated).toMatchObject({ ok: true, autoApproved: true, item: { status: "approved", decisionScope: "always" } });
    expect(afterDecisionInbox.listApprovals("pending")).toEqual([]);
  });
});
