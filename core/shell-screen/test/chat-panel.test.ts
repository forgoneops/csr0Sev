import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorRegistry, type ConnectorAdapter } from "../../connectors/src/index.ts";
import { ChatRuntime, ChatStore, createChatApiHandler, type ChatSession } from "../../chat/src/index.ts";
import {
  ChatApiError, applyStreamEvent, createChatApi, createChatPanelState, parsePayload,
  renderApprovals, renderConnectorOptions, renderMessages, renderSessionList,
} from "../src/chat-panel.ts";

const now = "2026-12-07T10:00:00.000Z";
const session = (over: Partial<ChatSession> = {}): ChatSession => ({
  id: "s1", title: "First", connectorId: "hermes", modelId: "m1", effort: "medium", room: "lair",
  budget: { maxTokens: 1000, usedTokens: 0, status: "ok" }, messages: [], queue: [], activeTurnId: null,
  createdAt: now, updatedAt: now, ...over,
});

describe("chat panel state and rendering", () => {
  test("stream events build an answer, tools, errors and end state", () => {
    const state = createChatPanelState();
    applyStreamEvent(state, { type: "snapshot", session: session() });
    state.activeId = "s1";
    const route = { id: "r", category: "default", connectorId: "hermes", modelId: "m1", reason: "", fallbackIndex: 0, status: "prepared" as const, preparedAt: now };
    applyStreamEvent(state, { type: "turn_start", sessionId: "s1", turnId: "t1", messageId: "a1", route });
    applyStreamEvent(state, { type: "delta", sessionId: "s1", turnId: "t1", messageId: "a1", text: "Hel" });
    applyStreamEvent(state, { type: "delta", sessionId: "s1", turnId: "t1", messageId: "a1", text: "lo <b>" });
    applyStreamEvent(state, { type: "tool_update", sessionId: "s1", turnId: "t1", messageId: "a1", tool: { id: "x", name: "fs.write", args: {}, state: "running", startedAt: now } });
    applyStreamEvent(state, { type: "tool_update", sessionId: "s1", turnId: "t1", messageId: "a1", tool: { id: "x", name: "fs.write", args: {}, state: "done", startedAt: now } });
    expect(state.sessions[0]!.activeTurnId).toBe("t1");
    const msg = state.sessions[0]!.messages[0]!;
    expect(msg.content).toBe("Hello <b>");
    expect(msg.toolCalls).toHaveLength(1);
    const html = renderMessages(state.sessions[0], "en");
    expect(html).toContain("Hello &lt;b&gt;");
    expect(html).not.toContain("<b>");
    expect(html).toContain("Writing…");
    applyStreamEvent(state, { type: "system_error", sessionId: "s1", turnId: "t1", messageId: "a1", error: { code: "x", cause: "Agent offline", fix: "Start it", action: "retry", retryable: true } });
    const dirty = applyStreamEvent(state, { type: "turn_end", sessionId: "s1", turnId: "t1", messageId: "a1", status: "error" });
    expect(dirty.has("status")).toBe(true);
    expect(state.sessions[0]!.activeTurnId).toBeNull();
    expect(renderMessages(state.sessions[0], "pl")).toContain("Naprawa: Start it");
  });

  test("session list marks the active one and escapes titles", () => {
    const state = createChatPanelState();
    state.sessions = [session({ title: "<x>" }), session({ id: "s2", title: "Two", updatedAt: "2026-12-07T11:00:00.000Z" })];
    state.activeId = "s1";
    const html = renderSessionList(state, "en");
    expect(html.indexOf("Two")).toBeLessThan(html.indexOf("&lt;x&gt;"));
    expect(html).toMatch(/data-cp-id="s1" aria-current="true"/);
    expect(renderSessionList(createChatPanelState(), "pl")).toContain("Brak rozmów");
  });

  test("approvals render approve/edit/reject, the edit form, and leave on decision", () => {
    const state = createChatPanelState();
    const approval = { id: "ap1", sessionId: "s1", turnId: "t1", connectorId: "hermes", toolName: "shell", actionSummary: "Run rm", payload: { cmd: "rm x" }, status: "pending" as const, createdAt: now };
    applyStreamEvent(state, { type: "approval_pending", sessionId: "s1", turnId: "t1", approval });
    let html = renderApprovals(state, "en");
    for (const action of ["approve", "edit", "reject"]) expect(html).toContain(`data-cp-action="${action}" data-cp-id="ap1"`);
    state.editing = { id: "ap1", draft: "{bad", error: "The details must be a JSON object." };
    html = renderApprovals(state, "en");
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('<label class="cp-label" for="cp-edit-ap1">');
    applyStreamEvent(state, { type: "approval_decided", sessionId: "s1", approval: { ...approval, status: "approved" } });
    expect(state.approvals).toHaveLength(0);
    expect(state.editing).toBeNull();
  });

  test("payload edits must be a JSON object", () => {
    expect(parsePayload('{"a":1}')).toEqual({ a: 1 });
    for (const bad of ["{bad", "[1]", "null", "3"]) expect(parsePayload(bad)).toBeNull();
  });

  test("connector picker keeps an unknown session connector selectable", () => {
    const state = createChatPanelState();
    state.sessions = [session({ connectorId: "gone", modelId: "old" })];
    state.activeId = "s1";
    const out = renderConnectorOptions(state, "en");
    expect(out.connectors).toContain('<option value="gone" selected>');
    expect(out.models).toContain('<option value="old" selected>');
  });
});

let dir = "";
let runtime: ChatRuntime | null = null;
afterEach(async () => {
  await runtime?.shutdown(); runtime = null;
  if (dir) await rm(dir, { recursive: true, force: true });
});

function fakeAdapter(): ConnectorAdapter {
  return {
    id: "hermes", label: "Fake", protocol: "cli", scope: "local", minVersion: "0.1.0",
    capabilities: { streaming: true, tools: true, thinking: true, attachments: [] },
    crew: { id: "hermes", name: "Caesar", role: { en: "Test", pl: "Test" }, monogram: "C", accent: "#175b45", defaultRoom: "lair" },
    async detect() { return { id: "hermes", installed: true, signedIn: true, proven: true, transportState: "ready", version: "1.0.0", minVersion: "0.1.0", detail: null, checkedAt: now }; },
    async models() { return [{ id: "m1", label: "Model 1", provider: "Fake", local: true, efforts: ["low", "medium", "high"] }]; },
    async *stream() { yield { type: "delta", text: "pong" }; yield { type: "done" }; },
  };
}

describe("chat panel API client against the real core/chat handler", () => {
  test("lists connectors, creates a session, sends a turn, decides approvals, surfaces errors", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-chat-panel-"));
    const connectors = new ConnectorRegistry({ adapters: [fakeAdapter()], routing: { filePath: join(dir, "routing.json") } });
    runtime = new ChatRuntime({ store: new ChatStore({ filePath: join(dir, "chat.json") }), connectors });
    await runtime.init();
    const handler = createChatApiHandler(runtime);
    const api = createChatApi(async (input, init) => (await handler(new Request(new URL(input, "http://127.0.0.1"), init))) ?? new Response("{}", { status: 404 }));

    expect((await api.connectors()).map(c => c.id)).toContain("hermes");
    const created = await api.createSession({ connectorId: "hermes", modelId: "m1" });
    expect((await api.sessions()).map(s => s.id)).toContain(created.id);
    expect((await api.updateSession(created.id, { title: "Renamed" })).title).toBe("Renamed");

    const sent = await api.sendTurn(created.id, "ping");
    expect(sent.queued).toBe(false);
    for (let i = 0; i < 50 && runtime.getSession(created.id)?.activeTurnId; i++) await Bun.sleep(10);
    expect(runtime.getSession(created.id)!.messages.map(m => m.content)).toEqual(["ping", "pong"]);

    const submit = async (summary: string) => {
      const res = await handler(new Request("http://127.0.0.1/api/approvals", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: created.id, toolName: "shell", actionSummary: summary, payload: { cmd: "ls" } }) }));
      return ((await res!.json()) as { approval: { id: string } }).approval.id;
    };
    const a1 = await submit("one"), a2 = await submit("two"), a3 = await submit("three");
    expect((await api.pendingApprovals()).map(a => a.id).sort()).toEqual([a1, a2, a3].sort());
    expect((await api.decide(a1, "approve")).status).toBe("approved");
    expect((await api.decide(a2, "reject")).status).toBe("rejected");
    const edited = await api.decide(a3, "edit", { cmd: "ls -la" });
    expect(edited.status).toBe("edited");
    expect(edited.editedPayload).toEqual({ cmd: "ls -la" });
    expect(await api.pendingApprovals()).toHaveLength(0);

    const err = await api.decide("missing", "approve").catch(e => e);
    expect(err).toBeInstanceOf(ChatApiError);
    expect((err as ChatApiError).status).toBe(404);
  });
});
