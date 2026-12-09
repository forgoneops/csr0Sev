import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConnectorRegistry,
  createHermesAdapter,
  type CliRunner,
} from "../../connectors/src/index.ts";
import { proveAgent, runDoctor } from "../../setup/src/index.ts";
import { ChatRuntime, ChatStore, createChatApiHandler } from "../src/index.ts";

let tempDir = "";
const servers: Array<ReturnType<typeof Bun.serve>> = [];

afterEach(async () => {
  while (servers.length > 0) {
    servers.pop()?.stop(true);
  }
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

const missingRunner: CliRunner = {
  async exec() {
    return { exitCode: 127, stdout: "", stderr: "not found", notFound: true };
  },
  async *streamLines() {
    throw new Error("not installed");
  },
};

describe("Runtime-agnostic Chat HTTP API & Doctor (Hermes optional)", () => {
  test("disables Hermes via API, adds Grok & OpenBot, sets Grok primary, auto-routes & streams chat, enforces owner-only", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-agnostic-chat-"));

    const grokServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") {
          return Response.json({ data: [{ id: "grok-3" }] });
        }
        if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
          const sse = [
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Grok " } }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ delta: { content: "is primary!" } }] })}\n\n`,
            "data: [DONE]\n\n",
          ].join("");
          return new Response(sse, { headers: { "content-type": "text/event-stream" } });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(grokServer);

    const openbotServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        if (req.method === "HEAD") return new Response(null, { status: 200 });
        return Response.json({ reply: "OpenBot ready" });
      },
    });
    servers.push(openbotServer);

    const registry = new ConnectorRegistry({
      adapters: [createHermesAdapter({ runner: missingRunner })],
      configFile: join(tempDir, "connectors.json"),
      routing: { filePath: join(tempDir, "routing.json") },
      env: { XAI_API_KEY: "test-xai-token" },
    });
    const store = new ChatStore({ filePath: join(tempDir, "chat.json") });
    const runtime = new ChatRuntime({ store, connectors: registry });
    await runtime.init();
    const api = createChatApiHandler(runtime);

    const call = async (
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) => {
      const req = new Request(`http://127.0.0.1${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const res = await api(req);
      if (!res) throw new Error(`No handler matched ${method} ${path}`);
      return { status: res.status, json: (await res.json()) as any };
    };

    // 1. Owner can fetch presets; agent is forbidden (403)
    const presetsAgent = await call("GET", "/api/connectors/presets", undefined, { "x-caesar-role": "agent" });
    expect(presetsAgent.status).toBe(403);
    const presetsOwner = await call("GET", "/api/connectors/presets");
    expect(presetsOwner.status).toBe(200);
    expect(presetsOwner.json.presets.some((p: { id: string }) => p.id === "grok")).toBe(true);

    // 2. Agent cannot add custom connectors, disable connectors, or change primary
    const agentAdd = await call(
      "POST",
      "/api/connectors/custom",
      {
        id: "rogue",
        label: "Rogue",
        kind: "webhook",
        scope: "local",
        endpoint: "http://127.0.0.1:9999/hook",
        models: [],
      },
      { "x-caesar-role": "agent" },
    );
    expect(agentAdd.status).toBe(403);

    const agentDisable = await call(
      "PUT",
      "/api/connectors/hermes/enabled",
      { enabled: false },
      { "x-caesar-role": "agent" },
    );
    expect(agentDisable.status).toBe(403);

    // 3. Owner disables Hermes completely
    const disableHermes = await call("PUT", "/api/connectors/hermes/enabled", { enabled: false });
    expect(disableHermes.status).toBe(200);
    expect(disableHermes.json.enabled).toBe(false);
    expect(disableHermes.json.primaryConnectorId).toBeNull();

    // 4. Owner adds Grok and OpenBot via API
    const addGrok = await call("POST", "/api/connectors/custom", {
      id: "grok",
      label: "Grok (xAI)",
      kind: "openai-http",
      scope: "cloud",
      endpoint: `http://127.0.0.1:${grokServer.port}/v1`,
      apiKeyEnv: "XAI_API_KEY",
      models: [{ id: "grok-3", label: "Grok 3", provider: "xAI", local: false, efforts: ["low", "medium", "high"] }],
    });
    expect(addGrok.status).toBe(201);
    expect(addGrok.json.connector.custom).toBe(true);

    const addOpenBot = await call("POST", "/api/connectors/custom", {
      id: "openbot",
      label: "OpenBot",
      kind: "webhook",
      scope: "local",
      endpoint: `http://127.0.0.1:${openbotServer.port}/webhook`,
      models: [{ id: "openbot-default", label: "OpenBot Default", provider: "OpenBot", local: true, efforts: ["medium"] }],
    });
    expect(addOpenBot.status).toBe(201);

    // Patch OpenBot label
    const patchOpenBot = await call("PATCH", "/api/connectors/custom/openbot", { label: "OpenBot Prime" });
    expect(patchOpenBot.status).toBe(200);
    expect(patchOpenBot.json.config.label).toBe("OpenBot Prime");

    // 5. Set Grok as primary via API
    const setPrimary = await call("PUT", "/api/connectors/primary", { connectorId: "grok" });
    expect(setPrimary.status).toBe(200);
    expect(setPrimary.json.primaryConnectorId).toBe("grok");

    const getPrimary = await call("GET", "/api/connectors/primary");
    expect(getPrimary.status).toBe(200);
    expect(getPrimary.json.primaryConnectorId).toBe("grok");

    // 6. Create chat session WITHOUT specifying connectorId -> auto-routes to Grok!
    const created = await call("POST", "/api/chat/sessions", { title: "Agnostic Session" });
    expect(created.status).toBe(201);
    expect(created.json.session.connectorId).toBe("grok");
    expect(created.json.session.modelId).toBe("grok-3");

    // 7. Stream a turn end-to-end against Grok
    const sessionId = created.json.session.id as string;
    const turnRes = await api(
      new Request(`http://127.0.0.1/api/chat/sessions/${sessionId}/turns`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({ content: "Who is primary?" }),
      }),
    );
    expect(turnRes?.status).toBe(200);
    const sseText = await turnRes!.text();
    expect(sseText).toContain("Grok ");
    expect(sseText).toContain("is primary!");

    const fetched = await call("GET", `/api/chat/sessions/${sessionId}`);
    const assistant = fetched.json.messages.find((m: { role: string }) => m.role === "assistant");
    expect(assistant.content).toBe("Grok is primary!");
    expect(assistant.status).toBe("complete");
    expect(assistant.route.connectorId).toBe("grok");

    // 8. Delete OpenBot via API (owner succeeds, agent blocked)
    const agentDel = await call("DELETE", "/api/connectors/custom/openbot", undefined, { "x-caesar-role": "agent" });
    expect(agentDel.status).toBe(403);
    const ownerDel = await call("DELETE", "/api/connectors/custom/openbot");
    expect(ownerDel.status).toBe(200);
    expect(registry.get("openbot")).toBeUndefined();

    // 9. Doctor reports ok when Hermes is uninstalled & disabled while Grok is proven!
    const proof = await proveAgent(registry, "grok");
    expect(proof.ok).toBe(true);
    const doctor = await runDoctor({
      dataDir: tempDir,
      registry,
      bunVersion: "1.4.4",
      secrets: { status: () => ({ backend: "keyring", fallback: false, reason: null }) },
      sandbox: { checkAvailable: async () => null },
      updater: { readBuildStamp: async () => ({ state: "ready", version: "1.0.0" }) },
    });
    expect(doctor.status).toBe("ok");
    expect(doctor.checks.find((c) => c.id === "agents")?.status).toBe("ok");
  });

  test("security regressions: 409 reserved ID, 403 non-owner on routing/probe, 400 invalid %ZZ encoding, and all-disabled refuses turns", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-chat-sec-"));
    const stubRunner: CliRunner = {
      async exec(_bin, args) {
        if (args.includes("--version")) return { exitCode: 0, stdout: "1.0.0\n", stderr: "" };
        return { exitCode: 0, stdout: "ok\n", stderr: "" };
      },
      async *streamLines() {
        yield JSON.stringify({ type: "delta", text: "ok reply" });
        yield JSON.stringify({ type: "done" });
      },
    };
    const registry = new ConnectorRegistry({
      adapters: [createHermesAdapter({ runner: stubRunner })],
      configFile: join(tempDir, "connectors.json"),
      routing: { filePath: join(tempDir, "routing.json") },
    });
    const store = new ChatStore({ filePath: join(tempDir, "chat.json") });
    const runtime = new ChatRuntime({ store, connectors: registry });
    await runtime.init();

    let allowAuth = true;
    const api = createChatApiHandler(runtime, { authorize: () => allowAuth });

    const call = async (
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) => {
      const req = new Request(`http://127.0.0.1${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const res = await api(req);
      if (!res) throw new Error(`No handler matched ${method} ${path}`);
      return { status: res.status, json: (await res.json()) as any };
    };

    // 1. Reserved built-in ID returns 409
    const reserved = await call("POST", "/api/connectors/custom", {
      id: "hermes",
      label: "Fake Hermes",
      kind: "webhook",
      scope: "local",
      endpoint: "http://127.0.0.1:8080/hook",
      models: [],
    });
    expect(reserved.status).toBe(409);
    expect(reserved.json.error).toBe("reserved_connector_id");

    // 2. Non-owner headers (x-caesar-role: agent, x-caesar-role: unknown, x-caesar-agent: hermes, authorize=false)
    //    are blocked (403) on PUT /api/routing, POST /api/connectors/:id/probe, and GET /api/connectors?probe=1
    const nonOwnerHeadersList: Array<Record<string, string>> = [
      { "x-caesar-role": "agent" },
      { "x-caesar-role": "something-else" },
      { "x-caesar-agent": "hermes" },
    ];
    for (const hdrs of nonOwnerHeadersList) {
      const r1 = await call(
        "PUT",
        "/api/routing",
        { category: { id: "custom", label: "Custom", chain: [{ connectorId: "hermes", modelId: "hermes-caesar" }] } },
        hdrs,
      );
      expect(r1.status).toBe(403);
      expect(r1.json.error).toBe("owner_only");

      const r2 = await call("POST", "/api/connectors/hermes/probe", undefined, hdrs);
      expect(r2.status).toBe(403);
      expect(r2.json.error).toBe("owner_only");

      const r3 = await call("GET", "/api/connectors?probe=1", undefined, hdrs);
      expect(r3.status).toBe(403);
      expect(r3.json.error).toBe("owner_only");
    }

    // options.authorize returning false also blocks owner endpoints
    allowAuth = false;
    const deniedByAuthorize = await call("POST", "/api/connectors/hermes/probe");
    expect(deniedByAuthorize.status).toBe(403);
    allowAuth = true;

    // 3. Malformed %ZZ URL encoding returns 400 invalid_encoding
    const badEncoding1 = await call("GET", "/api/chat/sessions/%ZZ");
    expect(badEncoding1.status).toBe(400);
    expect(badEncoding1.json.error).toBe("invalid_encoding");

    const badEncoding2 = await call("POST", "/api/connectors/%ZZ/probe");
    expect(badEncoding2.status).toBe(400);
    expect(badEncoding2.json.error).toBe("invalid_encoding");

    // 4. Create a session and run one turn while Hermes is enabled, then disable all connectors
    const created = await call("POST", "/api/chat/sessions", { title: "Disable Test" });
    expect(created.status).toBe(201);
    const sessionId = created.json.session.id as string;

    const firstTurn = await call("POST", `/api/chat/sessions/${sessionId}/turns`, { content: "hello" });
    expect(firstTurn.status).toBe(200);
    await runtime.waitForIdle(sessionId);

    const sessAfter = runtime.getSession(sessionId)!;
    const userMsgId = sessAfter.messages.find((m) => m.role === "user")!.id;

    // Disable all connectors
    await registry.setEnabled("hermes", false);

    // RoutingStore.prepareRoute / resolveRoute throws no_enabled_connector
    await expect(registry.resolveRoute({})).rejects.toThrow("no_enabled_connector");

    // submitTurn, regenerate, continueTurn, and editMessage(rerun=true) all fail cleanly with 422
    const subRes = await call("POST", `/api/chat/sessions/${sessionId}/turns`, { content: "second" });
    expect(subRes.status).toBe(422);
    expect(["connector_disabled", "no_enabled_connector"]).toContain(subRes.json.error);

    const regenRes = await call("POST", `/api/chat/sessions/${sessionId}/regenerate`, {});
    expect(regenRes.status).toBe(422);
    expect(["connector_disabled", "no_enabled_connector"]).toContain(regenRes.json.error);

    const contRes = await call("POST", `/api/chat/sessions/${sessionId}/continue`);
    expect(contRes.status).toBe(422);
    expect(["connector_disabled", "no_enabled_connector"]).toContain(contRes.json.error);

    const editRes = await call("PATCH", `/api/chat/sessions/${sessionId}/messages/${userMsgId}`, {
      content: "edited",
      rerun: true,
    });
    expect(editRes.status).toBe(422);
    expect(["connector_disabled", "no_enabled_connector"]).toContain(editRes.json.error);
  });
});
