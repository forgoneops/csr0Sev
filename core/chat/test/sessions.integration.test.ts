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
import { ChatRuntime, ChatStore, createChatApiHandler } from "../src/index.ts";

let tempDir = "";
const runtimes: ChatRuntime[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

type SeenTurn = { sessionId: string; model: string; userMessages: string[] };

function makeAdapter(id: "hermes" | "claude", seen: SeenTurn[]): ConnectorAdapter {
  const model = `${id}-model`;
  return {
    id,
    label: `Test ${id}`,
    protocol: "cli",
    scope: "local",
    minVersion: "1.0.0",
    capabilities: { streaming: true, tools: false, thinking: false, attachments: ["text/*"] },
    crew: {
      id,
      name: id,
      role: { en: "Test agent", pl: "Agent testowy" },
      monogram: id.slice(0, 1).toUpperCase(),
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
        minVersion: "1.0.0",
        detail: "ready",
        checkedAt: "2026-12-07T00:00:00.000Z",
      };
    },
    async models() {
      return [{ id: model, label: model, provider: id, local: true, efforts: ["low", "medium", "high"] }];
    },
    async *stream(request: ConnectorTurnRequest): AsyncIterable<ConnectorEvent> {
      const userMessages = request.messages.filter((message) => message.role === "user").map((message) => message.content);
      seen.push({ sessionId: request.sessionId, model: request.model, userMessages });
      const lastUser = userMessages.at(-1) ?? "";
      yield { type: "delta", text: `${id} reply: ${lastUser}` };
      yield { type: "done" };
    },
  };
}

async function setup(adapters: ConnectorAdapter[]) {
  tempDir = await mkdtemp(join(tmpdir(), "caesar-sessions-http-"));
  const chatFile = join(tempDir, "chat-state.json");
  const routingFile = join(tempDir, "routing.json");
  const start = async () => {
    const store = new ChatStore({ filePath: chatFile });
    const connectors = new ConnectorRegistry({ adapters, routing: { filePath: routingFile } });
    const runtime = new ChatRuntime({ store, connectors });
    await runtime.init();
    runtimes.push(runtime);
    return { runtime, handle: createChatApiHandler(runtime) };
  };
  return { start, ...(await start()) };
}

async function call(
  handle: (request: Request) => Promise<Response | null>,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const response = await handle(new Request(`http://caesar.test${path}`, init));
  if (!response) throw new Error(`No chat API route handled ${path}`);
  return response;
}

function jsonPost(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

describe("ChatRuntime and ChatStore session HTTP integration", () => {
  test("creates a session, appends a turn, and serves the saved session after reopening the store", async () => {
    const seen: SeenTurn[] = [];
    const { runtime, handle, start } = await setup([makeAdapter("hermes", seen)]);

    const createdResponse = await call(
      handle,
      "/api/chat/sessions",
      jsonPost({ connectorId: "hermes", modelId: "hermes-model", title: "Persist me", room: "lair" }),
    );
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as { ok: boolean; id: string; session: { id: string; messages: unknown[] } };
    expect(created.ok).toBe(true);
    expect(created.id).toBe(created.session.id);
    expect(created.session).toMatchObject({ connectorId: "hermes", modelId: "hermes-model", title: "Persist me", room: "lair", messages: [] });

    const turnResponse = await call(
      handle,
      `/api/chat/sessions/${created.id}/turns`,
      jsonPost({ content: "keep this exchange" }),
    );
    expect(turnResponse.status).toBe(200);
    expect((await turnResponse.json()) as { ok: boolean; queued: boolean }).toMatchObject({ ok: true, queued: false });
    await runtime.waitForIdle(created.id);

    const sessionResponse = await call(handle, `/api/chat/sessions/${created.id}`);
    expect(sessionResponse.status).toBe(200);
    const saved = (await sessionResponse.json()) as { session: { messages: Array<{ role: string; content: string; status: string }> } };
    expect(saved.session.messages.map(({ role, content, status }) => ({ role, content, status }))).toEqual([
      { role: "user", content: "keep this exchange", status: "complete" },
      { role: "assistant", content: "hermes reply: keep this exchange", status: "complete" },
    ]);

    // A new ChatStore/ChatRuntime pair reads the persisted file as after reopen.
    await runtime.shutdown();
    const reopened = await start();
    const reopenedListResponse = await call(reopened.handle, "/api/chat/sessions");
    expect(reopenedListResponse.status).toBe(200);
    expect((await reopenedListResponse.json()) as { sessions: Array<{ id: string }> }).toMatchObject({ sessions: [{ id: created.id }] });

    const reopenedSessionResponse = await call(reopened.handle, `/api/chat/sessions/${created.id}`);
    expect(reopenedSessionResponse.status).toBe(200);
    const reopenedSession = (await reopenedSessionResponse.json()) as { session: { title: string; messages: Array<{ role: string; content: string }> } };
    expect(reopenedSession.session).toMatchObject({
      title: "Persist me",
      messages: [
        { role: "user", content: "keep this exchange" },
        { role: "assistant", content: "hermes reply: keep this exchange" },
      ],
    });
    expect(seen).toEqual([{ sessionId: created.id, model: "hermes-model", userMessages: ["keep this exchange"] }]);
  });

  test("keeps connector routing and message history isolated between sessions", async () => {
    const seenHermes: SeenTurn[] = [];
    const seenClaude: SeenTurn[] = [];
    const { runtime, handle } = await setup([
      makeAdapter("hermes", seenHermes),
      makeAdapter("claude", seenClaude),
    ]);

    async function create(connectorId: "hermes" | "claude") {
      const response = await call(handle, "/api/chat/sessions", jsonPost({ connectorId, modelId: `${connectorId}-model` }));
      expect(response.status).toBe(201);
      return (await response.json()) as { id: string; session: { id: string; connectorId: string } };
    }
    async function send(sessionId: string, content: string) {
      const response = await call(handle, `/api/chat/sessions/${sessionId}/turns`, jsonPost({ content }));
      expect(response.status).toBe(200);
      await runtime.waitForIdle(sessionId);
    }

    const hermes = await create("hermes");
    const claude = await create("claude");
    expect(hermes.id).not.toBe(claude.id);
    expect(hermes.session.connectorId).toBe("hermes");
    expect(claude.session.connectorId).toBe("claude");

    await send(hermes.id, "hermes-only prompt");
    await send(claude.id, "claude-only prompt");
    await send(hermes.id, "hermes follow-up");
    await send(claude.id, "claude follow-up");

    const hermesResponse = await call(handle, `/api/chat/sessions/${hermes.id}`);
    const claudeResponse = await call(handle, `/api/chat/sessions/${claude.id}`);
    const hermesSession = (await hermesResponse.json()) as { session: { connectorId: string; messages: Array<{ role: string; content: string }> } };
    const claudeSession = (await claudeResponse.json()) as { session: { connectorId: string; messages: Array<{ role: string; content: string }> } };

    expect(hermesSession.session.connectorId).toBe("hermes");
    expect(claudeSession.session.connectorId).toBe("claude");
    expect(hermesSession.session.messages).toHaveLength(4);
    expect(claudeSession.session.messages).toHaveLength(4);
    expect(hermesSession.session.messages.map((message) => message.content).join(" ")).toContain("hermes-only prompt");
    expect(hermesSession.session.messages.map((message) => message.content).join(" ")).not.toContain("claude-only prompt");
    expect(claudeSession.session.messages.map((message) => message.content).join(" ")).toContain("claude-only prompt");
    expect(claudeSession.session.messages.map((message) => message.content).join(" ")).not.toContain("hermes-only prompt");

    expect(seenHermes.map((turn) => turn.sessionId)).toEqual([hermes.id, hermes.id]);
    expect(seenClaude.map((turn) => turn.sessionId)).toEqual([claude.id, claude.id]);
    expect(seenHermes[1]?.userMessages).toEqual(["hermes-only prompt", "hermes follow-up"]);
    expect(seenClaude[1]?.userMessages).toEqual(["claude-only prompt", "claude follow-up"]);
    expect(seenHermes.every((turn) => turn.model === "hermes-model")).toBe(true);
    expect(seenClaude.every((turn) => turn.model === "claude-model")).toBe(true);
  });
});
