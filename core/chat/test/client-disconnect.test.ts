import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorRegistry, type ConnectorAdapter, type ConnectorEvent, type ConnectorTurnRequest } from "../../connectors/src/index.ts";
import { ChatRuntime, ChatStore, createChatApiHandler } from "../src/index.ts";

// K-2 regression guard: closing the client (PWA) must not abort the agent turn.
let tempDir = "";
const runtimes: ChatRuntime[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  tempDir = "";
});

function slowAdapter(gate: Promise<void>, state: { aborted: boolean }): ConnectorAdapter {
  return {
    id: "hermes",
    label: "Slow",
    protocol: "cli",
    scope: "local",
    minVersion: "1.0.0",
    capabilities: { streaming: true, tools: false, thinking: false, attachments: [] },
    crew: { id: "hermes", name: "hermes", role: { en: "Test", pl: "Test" }, monogram: "H", accent: "#175b45", defaultRoom: "lair" },
    async detect() {
      return { id: "hermes", installed: true, signedIn: true, proven: true, transportState: "ready", version: "1.0.0", minVersion: "1.0.0", detail: "ready", checkedAt: "2026-12-07T00:00:00.000Z" };
    },
    async models() {
      return [{ id: "m", label: "m", provider: "hermes", local: true, efforts: ["low"] }];
    },
    async *stream(_request: ConnectorTurnRequest, opts?: { signal?: AbortSignal }): AsyncIterable<ConnectorEvent> {
      opts?.signal?.addEventListener("abort", () => (state.aborted = true));
      yield { type: "delta", text: "first " };
      await Promise.race([gate, new Promise<void>((r) => (opts?.signal?.aborted ? r() : opts?.signal?.addEventListener("abort", () => r())))]);
      if (opts?.signal?.aborted) return;
      yield { type: "delta", text: "second" };
      yield { type: "done" };
    },
  };
}

async function setup(gate: Promise<void>, state: { aborted: boolean }) {
  tempDir = await mkdtemp(join(tmpdir(), "caesar-disconnect-"));
  const store = new ChatStore({ filePath: join(tempDir, "chat-state.json") });
  const connectors = new ConnectorRegistry({ adapters: [slowAdapter(gate, state)], routing: { filePath: join(tempDir, "routing.json") } });
  const runtime = new ChatRuntime({ store, connectors });
  await runtime.init();
  runtimes.push(runtime);
  const handle = createChatApiHandler(runtime);
  const call = async (path: string, init?: RequestInit) => (await handle(new Request(`http://caesar.test${path}`, init)))!;
  const created = (await (await call("/api/chat/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ connectorId: "hermes", modelId: "m" }) })).json()) as { id: string };
  return { runtime, call, id: created.id };
}

async function startSseTurn(call: (p: string, i?: RequestInit) => Promise<Response>, id: string, ac: AbortController) {
  const res = await call(`/api/chat/sessions/${id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({ content: "hi" }),
    signal: ac.signal,
  });
  const reader = res.body!.getReader();
  await reader.read(); // snapshot arrives: turn is live
  return reader;
}

describe("client disconnect (K-2)", () => {
  test("turn completes and is persisted after the SSE client disconnects mid-turn", async () => {
    let release!: () => void;
    const state = { aborted: false };
    const { runtime, call, id } = await setup(new Promise<void>((r) => (release = r)), state);

    const ac = new AbortController();
    const reader = await startSseTurn(call, id, ac);
    await reader.cancel(); // client closes the stream
    ac.abort(); // and the request

    release();
    await runtime.waitForIdle(id);

    expect(state.aborted).toBe(false);
    const { session } = (await (await call(`/api/chat/sessions/${id}`)).json()) as { session: { messages: Array<{ role: string; content: string; status: string }> } };
    expect(session.messages.at(-1)).toMatchObject({ role: "assistant", content: "first second", status: "complete" });
  });

  test("explicit stop still cancels the turn", async () => {
    const state = { aborted: false };
    const { runtime, call, id } = await setup(new Promise<void>(() => {}), state);

    const ac = new AbortController();
    const reader = await startSseTurn(call, id, ac);
    await reader.cancel();
    const stop = (await (await call(`/api/chat/sessions/${id}/stop`, { method: "POST" })).json()) as { stopped: boolean };
    await runtime.waitForIdle(id);

    expect(stop.stopped).toBe(true);
    expect(state.aborted).toBe(true);
    const { session } = (await (await call(`/api/chat/sessions/${id}`)).json()) as { session: { messages: Array<{ status: string }> } };
    expect(session.messages.at(-1)?.status).toBe("stopped");
  });
});
