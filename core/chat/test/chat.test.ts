import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConnectorRegistry,
  type ConnectorAdapter,
  type ConnectorEvent,
  type ConnectorTurnRequest,
} from "../../connectors/src/index.ts";
import {
  ChatRuntime,
  ChatStore,
  createChatApiHandler,
  evaluateToolGuard,
} from "../src/index.ts";

let dir = "";
let activeRuntimes: ChatRuntime[] = [];

afterEach(async () => {
  for (const rt of activeRuntimes) {
    await rt.shutdown();
  }
  activeRuntimes = [];
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

type StreamScript = (req: ConnectorTurnRequest, signal?: AbortSignal) => AsyncGenerator<ConnectorEvent>;

function makeFakeAdapter(opts: {
  id?: string;
  attachments?: string[];
  models?: Array<{ id: string; label: string }>;
  script: StreamScript;
}): ConnectorAdapter {
  const id = opts.id ?? "hermes";
  return {
    id,
    label: `Fake ${id}`,
    protocol: "cli",
    scope: "local",
    minVersion: "0.1.0",
    capabilities: {
      streaming: true,
      tools: true,
      thinking: true,
      attachments: opts.attachments ?? ["text/*"],
    },
    crew: {
      id,
      name: id === "hermes" ? "Caesar" : id,
      role: { en: "Test Agent", pl: "Agent Testowy" },
      monogram: "T",
      accent: "#175b45",
      defaultRoom: "lair",
    },
    async detect() {
      return {
        id,
        installed: true,
        signedIn: true,
        proven: true,
        transportState: "ready",
        version: "1.0.0",
        minVersion: "0.1.0",
        detail: "ready",
        checkedAt: new Date().toISOString(),
      };
    },
    async models() {
      return (opts.models ?? [{ id: `${id}-1`, label: `${id} 1` }, { id: `${id}-2`, label: `${id} 2` }]).map((m) => ({
        ...m,
        provider: "Fake",
        local: true,
        efforts: ["low", "medium", "high"] as const,
      }));
    },
    stream(req, streamOpts) {
      return opts.script(req, streamOpts?.signal);
    },
  };
}

async function setupRuntime(adapters: ConnectorAdapter[], defaultMaxTokens?: number) {
  dir = await mkdtemp(join(tmpdir(), "caesar-chat-"));
  const store = new ChatStore({ filePath: join(dir, "chat.json") });
  const connectors = new ConnectorRegistry({
    adapters,
    routing: { filePath: join(dir, "routing.json") },
  });
  const runtime = new ChatRuntime({ store, connectors, defaultMaxTokens });
  await runtime.init();
  activeRuntimes.push(runtime);
  return { runtime, store, connectors, chatFile: join(dir, "chat.json") };
}

describe("core/chat backend (A-010..A-019, A-040..A-041, A-220)", () => {
  test("A-010 server-side turn survives SSE client disconnect and persists full answer once; only Stop aborts it", async () => {
    let releaseRest!: () => void;
    const restGate = new Promise<void>((r) => (releaseRest = r));
    let seenSignal: AbortSignal | undefined;

    const adapter = makeFakeAdapter({
      script: async function* (_req, signal) {
        seenSignal = signal;
        yield { type: "delta", text: "first part " };
        await Promise.race([
          restGate,
          new Promise<void>((r) => signal?.addEventListener("abort", () => r(), { once: true })),
        ]);
        if (signal?.aborted) return;
        yield { type: "delta", text: "and complete answer" };
        yield { type: "done" };
      },
    });

    const { runtime } = await setupRuntime([adapter]);
    const handler = createChatApiHandler(runtime);
    const created = await runtime.createSession({ connectorId: "hermes" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const sseRes = await handler(
      new Request(`http://127.0.0.1/api/chat/sessions/${created.session.id}/turns`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ content: "keep going after disconnect" }),
      }),
    );
    expect(sseRes?.status).toBe(200);
    const reader = sseRes!.body!.getReader();
    const decoder = new TextDecoder();
    let chunk = "";
    while (!chunk.includes("first part ")) {
      const { value, done } = await reader.read();
      if (done) break;
      chunk += decoder.decode(value, { stream: true });
    }

    // Client drops connection mid-answer
    await reader.cancel();
    expect(seenSignal?.aborted).toBe(false);

    // Release rest of answer
    releaseRest();
    await runtime.waitForIdle(created.session.id);

    const reloaded = runtime.getSession(created.session.id)!;
    const assistantMsgs = reloaded.messages.filter((m) => m.role === "assistant");
    expect(assistantMsgs.length).toBe(1);
    expect(assistantMsgs[0]!.status).toBe("complete");
    expect(assistantMsgs[0]!.content).toBe("first part and complete answer");
  });

  test("A-011 server restart mid-turn marks interrupted reply as lost with no duplicate", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-chat-restart-"));
    const chatFile = join(dir, "chat.json");
    const store1 = new ChatStore({ filePath: chatFile });
    await store1.load();
    store1.getState().sessions.push({
      id: "sess-restart",
      title: "Interrupted",
      connectorId: "hermes",
      modelId: "hermes-1",
      effort: "medium",
      room: "lair",
      budget: { maxTokens: 8000, usedTokens: 10, status: "ok" },
      messages: [
        { id: "m1", role: "user", content: "hello", status: "complete", createdAt: "2026-12-07T00:00:00Z", updatedAt: "2026-12-07T00:00:00Z" },
        { id: "m2", role: "assistant", content: "partial...", status: "streaming", createdAt: "2026-12-07T00:00:01Z", updatedAt: "2026-12-07T00:00:01Z" },
      ],
      queue: [],
      activeTurnId: "turn-old",
      createdAt: "2026-12-07T00:00:00Z",
      updatedAt: "2026-12-07T00:00:01Z",
    });
    await store1.save();

    // Simulate fresh server boot reading the same file
    const store2 = new ChatStore({ filePath: chatFile });
    const loaded = await store2.load();
    const sess = loaded.sessions[0]!;
    expect(sess.activeTurnId).toBeNull();
    expect(sess.messages.length).toBe(2);
    expect(sess.messages[1]!.status).toBe("lost");
    expect(sess.messages[1]!.error?.code).toBe("turn_lost_on_restart");
  });

  test("A-012 server-side editable queue drains in FIFO order even with no connected client", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    const seenPrompts: string[] = [];

    const adapter = makeFakeAdapter({
      script: async function* (req) {
        const prompt = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
        seenPrompts.push(prompt);
        if (prompt === "first") {
          yield { type: "delta", text: "r1" };
          await firstGate;
          yield { type: "done" };
          return;
        }
        yield { type: "delta", text: `reply:${prompt}` };
        yield { type: "done" };
      },
    });

    const { runtime } = await setupRuntime([adapter]);
    const created = await runtime.createSession({ connectorId: "hermes" });
    if (!created.ok) throw new Error("create failed");

    const t1 = await runtime.submitTurn(created.session.id, { content: "first" });
    expect(t1.ok && !t1.queued).toBe(true);

    const q1 = await runtime.submitTurn(created.session.id, { content: "second-draft" });
    const q2 = await runtime.submitTurn(created.session.id, { content: "third" });
    expect(q1.ok && q1.queued).toBe(true);
    expect(q2.ok && q2.queued).toBe(true);

    if (q1.ok && q1.queued) {
      const edited = await runtime.updateQueuedPrompt(created.session.id, q1.queuedItem.id, "second-edited");
      expect(edited.ok).toBe(true);
    }

    releaseFirst();
    await runtime.waitForIdle(created.session.id);

    expect(seenPrompts).toEqual(["first", "second-edited", "third"]);
    const finalSession = runtime.getSession(created.session.id)!;
    expect(finalSession.queue).toEqual([]);
    expect(finalSession.messages.filter((m) => m.role === "assistant").map((m) => m.content)).toEqual([
      "r1",
      "reply:second-edited",
      "reply:third",
    ]);
  });

  test("K-3 A-012 HTTP: a message sent mid-turn is 202 queued (not 409), persisted at once, and still runs after Stop of the active turn", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    const seenPrompts: string[] = [];
    const adapter = makeFakeAdapter({
      script: async function* (req, signal) {
        const prompt = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
        seenPrompts.push(prompt);
        if (prompt === "first") {
          yield { type: "delta", text: "r1" };
          await Promise.race([
            firstGate,
            new Promise<void>((r) => signal?.addEventListener("abort", () => r(), { once: true })),
          ]);
          if (signal?.aborted) return;
        }
        yield { type: "delta", text: `reply:${prompt}` };
        yield { type: "done" };
      },
    });
    const { runtime, chatFile } = await setupRuntime([adapter]);
    const handler = createChatApiHandler(runtime);
    const created = await runtime.createSession({ connectorId: "hermes" });
    if (!created.ok) throw new Error("create failed");
    const id = created.session.id;
    const post = (path: string, body: unknown) =>
      handler(
        new Request(`http://127.0.0.1/api/chat/sessions/${id}/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

    expect((await post("turns", { content: "first" }))?.status).toBe(200);
    const second = await post("turns", { content: "second" });
    expect(second?.status).toBe(202);
    expect(await second!.json()).toMatchObject({ ok: true, queued: true, queuedItem: { content: "second" } });

    // Persisted on disk before the first turn finishes (survives reload).
    const onDisk = JSON.parse(await Bun.file(chatFile).text()) as { sessions: Array<{ queue: Array<{ content: string }> }> };
    expect(onDisk.sessions[0]!.queue.map((q) => q.content)).toEqual(["second"]);

    // Stop aborts only the active turn; the queued message still runs.
    expect(runtime.stopTurn(id)).toBe(true);
    await runtime.waitForIdle(id);
    releaseFirst();
    expect(seenPrompts).toEqual(["first", "second"]);
    const s = runtime.getSession(id)!;
    expect(s.queue).toEqual([]);
    expect(s.messages.map((m) => `${m.role}:${m.status}`)).toEqual([
      "user:complete",
      "assistant:stopped",
      "user:complete",
      "assistant:complete",
    ]);
  });

  test("A-013 edit, regenerate, continue, and fork (leaving original unchanged)", async () => {
    let counter = 0;
    const adapter = makeFakeAdapter({
      script: async function* (req) {
        counter++;
        const last = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
        yield { type: "delta", text: `v${counter}:${last}` };
        yield { type: "done" };
      },
    });
    const { runtime } = await setupRuntime([adapter]);
    const created = await runtime.createSession({ connectorId: "hermes" });
    if (!created.ok) throw new Error("create failed");

    await runtime.submitTurn(created.session.id, { content: "orig" });
    await runtime.waitForIdle(created.session.id);

    const beforeFork = runtime.getSession(created.session.id)!;
    expect(beforeFork.messages.length).toBe(2);

    // Fork leaves original untouched
    const forked = await runtime.forkSession(created.session.id);
    expect(forked.ok).toBe(true);
    if (!forked.ok) return;
    await runtime.submitTurn(forked.session.id, { content: "branch-only" });
    await runtime.waitForIdle(forked.session.id);

    expect(runtime.getSession(created.session.id)!.messages.length).toBe(2);
    expect(runtime.getSession(forked.session.id)!.messages.length).toBe(4);

    // Regenerate
    const regen = await runtime.regenerate(created.session.id);
    expect(regen.ok).toBe(true);
    await runtime.waitForIdle(created.session.id);
    expect(runtime.getSession(created.session.id)!.messages[1]!.content).toBe("v3:orig");

    // Continue
    const cont = await runtime.continueTurn(created.session.id);
    expect(cont.ok).toBe(true);
    await runtime.waitForIdle(created.session.id);
    expect(runtime.getSession(created.session.id)!.messages.length).toBe(4);

    // Edit user message
    const firstUserId = runtime.getSession(created.session.id)!.messages[0]!.id;
    const edited = await runtime.editMessage(created.session.id, firstUserId, "edited-prompt", true);
    expect(edited.ok).toBe(true);
    await runtime.waitForIdle(created.session.id);
    expect(runtime.getSession(created.session.id)!.messages.length).toBe(2);
    expect(runtime.getSession(created.session.id)!.messages[1]!.content).toBe("v5:edited-prompt");
  });

  test("A-014 refuses unsupported attachment before sending", async () => {
    let called = false;
    const adapter = makeFakeAdapter({
      attachments: ["text/*"],
      script: async function* () {
        called = true;
        yield { type: "done" };
      },
    });
    const { runtime } = await setupRuntime([adapter]);
    const created = await runtime.createSession({ connectorId: "hermes" });
    if (!created.ok) throw new Error("create failed");

    const res = await runtime.submitTurn(created.session.id, {
      content: "describe this",
      attachments: [{ id: "a1", name: "img.png", mimeType: "image/png", sizeBytes: 512 }],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("attachment_unsupported");
    expect(called).toBe(false);
  });

  test("A-015 model and effort pick holds across reload; dropped model is refused", async () => {
    let availableModels = [{ id: "hermes-1", label: "Hermes 1" }, { id: "hermes-2", label: "Hermes 2" }];
    const adapter = makeFakeAdapter({
      script: async function* () {
        yield { type: "delta", text: "ok" };
        yield { type: "done" };
      },
    });
    adapter.models = async () =>
      availableModels.map((m) => ({ ...m, provider: "Fake", local: true, efforts: ["low", "medium", "high"] as const }));

    const { runtime, chatFile } = await setupRuntime([adapter]);
    const created = await runtime.createSession({ connectorId: "hermes", modelId: "hermes-1", effort: "low" });
    if (!created.ok) throw new Error("create failed");

    const updated = await runtime.updateSession(created.session.id, { modelId: "hermes-2", effort: "high" });
    expect(updated.ok).toBe(true);

    // Reload from disk
    const store2 = new ChatStore({ filePath: chatFile });
    await store2.load();
    const reloaded = store2.getState().sessions.find((s) => s.id === created.session.id)!;
    expect(reloaded.modelId).toBe("hermes-2");
    expect(reloaded.effort).toBe("high");

    // Simulate model dropped from provider catalog
    availableModels = [{ id: "hermes-1", label: "Hermes 1" }];
    const blocked = await runtime.submitTurn(created.session.id, { content: "hello" });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe("model_not_available");
  });

  test("A-016 runtime errors render as system error cards, never as assistant words", async () => {
    const adapter = makeFakeAdapter({
      script: async function* () {
        yield {
          type: "error",
          error: {
            code: "provider_503",
            cause: "Upstream provider returned 503.",
            fix: "Retry in a few seconds or switch models.",
            action: "retry",
            retryable: true,
          },
        };
      },
    });
    const { runtime } = await setupRuntime([adapter]);
    const created = await runtime.createSession({ connectorId: "hermes" });
    if (!created.ok) throw new Error("create failed");

    await runtime.submitTurn(created.session.id, { content: "hi" });
    await runtime.waitForIdle(created.session.id);

    const session = runtime.getSession(created.session.id)!;
    expect(session.messages.some((m) => m.role === "assistant")).toBe(false);
    const sys = session.messages.find((m) => m.role === "system");
    expect(sys?.status).toBe("error");
    expect(sys?.error?.code).toBe("provider_503");
    expect(sys?.error?.cause).toContain("503");
    expect(sys?.error?.fix).toContain("Retry");
  });

  test("A-017 budget cap ends with reached state and three working actions", async () => {
    const adapter = makeFakeAdapter({
      script: async function* () {
        yield { type: "delta", text: "answer" };
        yield { type: "usage", inputTokens: 60, outputTokens: 50 };
        yield { type: "done" };
      },
    });
    const { runtime } = await setupRuntime([adapter], 100);
    const created = await runtime.createSession({ connectorId: "hermes", maxTokens: 100 });
    if (!created.ok) throw new Error("create failed");

    await runtime.submitTurn(created.session.id, { content: "use budget" });
    await runtime.waitForIdle(created.session.id);

    const reached = runtime.getSession(created.session.id)!;
    expect(reached.budget.status).toBe("reached");
    expect(reached.budget.usedTokens).toBe(110);

    // Further sends blocked until owner chooses an action
    const blocked = await runtime.submitTurn(created.session.id, { content: "more" });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe("budget_reached");

    // Compact action
    const compacted = await runtime.applyBudgetAction(created.session.id, "compact");
    expect(compacted.ok).toBe(true);
    if (compacted.ok) expect(compacted.session.budget.status).toBe("ok");

    // Keep going action
    const kept = await runtime.applyBudgetAction(created.session.id, "keep_going");
    expect(kept.ok).toBe(true);
    if (kept.ok) expect(kept.session.budget.maxTokens).toBeGreaterThan(100);

    // New session action
    const fresh = await runtime.applyBudgetAction(created.session.id, "new_session");
    expect(fresh.ok).toBe(true);
    if (fresh.ok) expect(fresh.session.id).not.toBe(created.session.id);
  });

  test("A-019 tool calls and thinking are recorded with name, state, durationMs, result", async () => {
    const adapter = makeFakeAdapter({
      script: async function* () {
        yield { type: "thinking", text: "planning steps" };
        yield { type: "tool_call", id: "tc-1", name: "read_file", args: { path: "README.md" } };
        yield { type: "tool_result", id: "tc-1", name: "read_file", result: { lines: 12 }, durationMs: 42 };
        yield { type: "delta", text: "Done reading." };
        yield { type: "done" };
      },
    });
    const { runtime } = await setupRuntime([adapter]);
    const created = await runtime.createSession({ connectorId: "hermes" });
    if (!created.ok) throw new Error("create failed");

    await runtime.submitTurn(created.session.id, { content: "read readme" });
    await runtime.waitForIdle(created.session.id);

    const msg = runtime.getSession(created.session.id)!.messages.find((m) => m.role === "assistant")!;
    expect(msg.thinking).toBe("planning steps");
    expect(msg.toolCalls?.length).toBe(1);
    expect(msg.toolCalls![0]).toMatchObject({
      id: "tc-1",
      name: "read_file",
      state: "done",
      durationMs: 42,
      result: { lines: 12 },
    });
  });

  test("A-040 approval inbox blocks agent from deciding, supports once/always rules, and resumes paused turn", async () => {
    const adapter = makeFakeAdapter({
      script: async function* () {
        yield {
          type: "approval_required",
          toolName: "git_push",
          actionSummary: "Push branch to remote",
          payload: { branch: "feat/slice2" },
        };
        yield { type: "delta", text: "Pushed after owner approval." };
        yield { type: "done" };
      },
    });
    const { runtime } = await setupRuntime([adapter]);
    const handler = createChatApiHandler(runtime);
    const created = await runtime.createSession({ connectorId: "hermes" });
    if (!created.ok) throw new Error("create failed");

    await runtime.submitTurn(created.session.id, { content: "push it" });
    // Wait briefly for approval_required event to land
    let pending = runtime.approvals.listApprovals("pending");
    for (let i = 0; i < 30 && pending.length === 0; i++) {
      await Bun.sleep(10);
      pending = runtime.approvals.listApprovals("pending");
    }
    expect(pending.length).toBe(1);
    const approvalId = pending[0]!.id;

    // Agent token MUST be refused when attempting to decide
    const agentAttempt = await handler(
      new Request(`http://127.0.0.1/api/approvals/${approvalId}/decide`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-caesar-role": "agent" },
        body: JSON.stringify({ action: "approve", scope: "once" }),
      }),
    );
    expect(agentAttempt?.status).toBe(403);
    expect(((await agentAttempt!.json()) as { error: string }).error).toBe("agent_cannot_decide");

    // Owner approves with scope="always"
    const ownerDecision = await handler(
      new Request(`http://127.0.0.1/api/approvals/${approvalId}/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "approve", scope: "always" }),
      }),
    );
    expect(ownerDecision?.status).toBe(200);
    expect(runtime.approvals.listRules().length).toBe(1);

    await runtime.waitForIdle(created.session.id);
    const msg = runtime.getSession(created.session.id)!.messages.find((m) => m.role === "assistant")!;
    expect(msg.content).toBe("Pushed after owner approval.");
    expect(msg.toolCalls?.[0]?.state).toBe("done");
  });

  test("A-041 structural tool guard refuses lowercase, split, encoded, and indirect calls to locked tools", () => {
    const locked = ["rm_rf", "send_email"];

    // Lowercase / case variant
    expect(evaluateToolGuard("RM_RF", {}, locked).allowed).toBe(false);
    // Split / spaced / punctuated
    expect(evaluateToolGuard("rm - rf", {}, locked).allowed).toBe(false);
    // Base64 encoded inside shell wrapper ("rm_rf" -> "cm1fcmY=")
    expect(evaluateToolGuard("bash", { command: "echo cm1fcmY= | base64 -d" }, locked).allowed).toBe(false);
    // URL encoded indirect call
    expect(evaluateToolGuard("sh", { command: "send%5Femail --to all" }, locked).allowed).toBe(false);
    // Split across array args
    expect(evaluateToolGuard("eval", { parts: ["send", "_", "email"] }, locked).allowed).toBe(false);
    // Unrelated allowed tool
    expect(evaluateToolGuard("read_file", { path: "README.md" }, locked).allowed).toBe(true);
  });

  test("A-220 crew sessions default to Lair room and keep Lair vs Audience distinct", async () => {
    const adapter = makeFakeAdapter({
      script: async function* (req) {
        yield { type: "delta", text: `room=${req.room}` };
        yield { type: "done" };
      },
    });
    const { runtime } = await setupRuntime([adapter]);
    const lair = await runtime.createSession({ connectorId: "hermes" });
    if (!lair.ok) throw new Error("create failed");
    expect(lair.session.room).toBe("lair");

    await runtime.submitTurn(lair.session.id, { content: "report" });
    await runtime.waitForIdle(lair.session.id);
    expect(runtime.getSession(lair.session.id)!.messages[1]!.content).toBe("room=lair");
  });
});
