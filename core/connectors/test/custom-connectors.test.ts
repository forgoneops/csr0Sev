import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EgressPolicyStore } from "../../egress/src/index.ts";
import {
  CONNECTOR_PRESETS,
  ConnectorRegistry,
  createGenericCliAdapter,
  createHermesAdapter,
  createOpenAiHttpAdapter,
  createWebhookAdapter,
  validateCustomConnectorConfig,
  type CliRunner,
  type ConnectorEvent,
  type CustomConnectorConfig,
} from "../src/index.ts";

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

function createStubCliRunner(opts: {
  stdoutLines?: string[];
  onStream?: (binary: string, args: string[], stdin?: string) => void;
  notFound?: boolean;
} = {}): CliRunner {
  return {
    async exec(_binary, args) {
      if (opts.notFound) return { exitCode: 127, stdout: "", stderr: "not found", notFound: true };
      if (args.includes("--version")) return { exitCode: 0, stdout: "1.4.0\n", stderr: "" };
      return { exitCode: 0, stdout: "ok\n", stderr: "" };
    },
    async *streamLines(binary, args, streamOpts) {
      opts.onStream?.(binary, args, streamOpts?.stdin);
      for (const line of opts.stdoutLines ?? ["plain reply from custom cli"]) {
        yield line;
      }
    },
  };
}

describe("Runtime-agnostic custom connectors & registry", () => {
  test("CONNECTOR_PRESETS includes grok, openbot, ollama, openrouter, custom-cli, custom-http", () => {
    const ids = CONNECTOR_PRESETS.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining(["grok", "openbot", "ollama", "openrouter", "custom-cli", "custom-http"]),
    );
    expect(CONNECTOR_PRESETS.find((p) => p.id === "grok")?.endpoint).toBe("https://api.x.ai/v1");
    expect(CONNECTOR_PRESETS.find((p) => p.id === "ollama")?.endpoint).toBe("http://127.0.0.1:11434/v1");
    expect(CONNECTOR_PRESETS.find((p) => p.id === "openrouter")?.endpoint).toBe("https://openrouter.ai/api/v1");
  });

  test("OpenAI HTTP adapter (Grok) supports SSE streaming, JSON response, detect without secret leak, and egress policy", async () => {
    let seenAuth = "";
    let mode: "sse" | "json" = "sse";
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        seenAuth = req.headers.get("authorization") ?? "";
        if (url.pathname === "/v1/models" && req.method === "GET") {
          if (seenAuth !== "Bearer xai-super-secret-value") {
            return Response.json({ error: "unauthorized" }, { status: 401 });
          }
          return Response.json({ data: [{ id: "grok-3" }] });
        }
        if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
          if (mode === "sse") {
            const sse = [
              `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "thinking..." } }] })}\n\n`,
              `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`,
              `data: ${JSON.stringify({ choices: [{ delta: { content: "from Grok!" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`,
              "data: [DONE]\n\n",
            ].join("");
            return new Response(sse, {
              headers: { "content-type": "text/event-stream; charset=utf-8" },
            });
          }
          return Response.json({
            choices: [{ message: { content: "JSON reply from Grok" } }],
            usage: { prompt_tokens: 7, completion_tokens: 4 },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);

    const grokConfig: CustomConnectorConfig = {
      id: "grok",
      label: "Grok (xAI)",
      kind: "openai-http",
      scope: "cloud",
      endpoint: `http://127.0.0.1:${server.port}/v1`,
      apiKeyEnv: "XAI_API_KEY",
      models: [{ id: "grok-3", label: "Grok 3", provider: "xAI", local: false, efforts: ["low", "medium", "high"] }],
    };

    // Missing API key reports signed_out and never leaks secret
    const missingKeyAdapter = createOpenAiHttpAdapter(grokConfig, { env: {} });
    const hMissing = await missingKeyAdapter.detect();
    expect(hMissing.transportState).toBe("signed_out");
    expect(hMissing.detail).toContain("XAI_API_KEY");
    expect(hMissing.detail).not.toContain("xai-super-secret-value");

    // Egress policy blocks until allowed
    tempDir = await mkdtemp(join(tmpdir(), "caesar-grok-"));
    const egress = new EgressPolicyStore({ filePath: join(tempDir, "egress.json") });
    await egress.load();
    const adapter = createOpenAiHttpAdapter(grokConfig, {
      env: { XAI_API_KEY: "xai-super-secret-value" },
      egressPolicy: egress,
    });

    const hBlocked = await adapter.detect();
    expect(hBlocked.transportState).toBe("error");
    expect(hBlocked.detail).not.toContain("xai-super-secret-value");

    // Port-scoped egress: allowing bare 127.0.0.1 does not unlock 127.0.0.1:<port>
    await egress.setTarget("127.0.0.1", "connector:grok", true);
    const hWrongPort = await adapter.detect();
    expect(hWrongPort.transportState).toBe("error");

    await egress.setTarget(`127.0.0.1:${server.port}`, "connector:grok", true);
    const hReady = await adapter.detect();
    expect(hReady.transportState).toBe("ready");
    expect(hReady.installed).toBe(true);
    expect(hReady.signedIn).toBe(true);
    expect(hReady.detail).not.toContain("xai-super-secret-value");

    // SSE streaming turn
    const sseEvents: ConnectorEvent[] = [];
    for await (const ev of adapter.stream({
      sessionId: "s-grok",
      turnId: "t-1",
      model: "grok-3",
      room: "lair",
      messages: [{ role: "user", content: "hi" }],
    })) {
      sseEvents.push(ev);
    }
    expect(seenAuth).toBe("Bearer xai-super-secret-value");
    expect(sseEvents.some((e) => e.type === "thinking" && e.text === "thinking...")).toBe(true);
    expect(
      sseEvents
        .filter((e): e is Extract<ConnectorEvent, { type: "delta" }> => e.type === "delta")
        .map((e) => e.text)
        .join(""),
    ).toBe("Hello from Grok!");
    expect(sseEvents.some((e) => e.type === "usage" && e.inputTokens === 10 && e.outputTokens === 5)).toBe(true);
    expect(sseEvents.at(-1)?.type).toBe("done");

    // Non-streaming JSON turn
    mode = "json";
    const jsonEvents: ConnectorEvent[] = [];
    for await (const ev of adapter.stream({
      sessionId: "s-grok",
      turnId: "t-2",
      model: "grok-3",
      room: "lair",
      messages: [{ role: "user", content: "json please" }],
    })) {
      jsonEvents.push(ev);
    }
    expect(jsonEvents.some((e) => e.type === "delta" && e.text === "JSON reply from Grok")).toBe(true);
    expect(jsonEvents.at(-1)?.type).toBe("done");
  });

  test("Webhook adapter (OpenBot) POSTs structured turn payload and parses JSON & SSE responses", async () => {
    let lastPayload: Record<string, unknown> | null = null;
    let mode: "json" | "sse" = "json";
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        if (req.method === "HEAD") return new Response(null, { status: 405 });
        if (req.method === "POST") {
          lastPayload = (await req.json()) as Record<string, unknown>;
          if (mode === "json") {
            return Response.json({ reply: "OpenBot acknowledges order." });
          }
          const sse = [
            `data: ${JSON.stringify({ text: "OpenBot " })}\n\n`,
            `data: ${JSON.stringify({ content: "streaming!" })}\n\n`,
            "data: [DONE]\n\n",
          ].join("");
          return new Response(sse, { headers: { "content-type": "text/event-stream" } });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);

    const openbot = createWebhookAdapter({
      id: "openbot",
      label: "OpenBot",
      kind: "webhook",
      scope: "local",
      endpoint: `http://127.0.0.1:${server.port}/webhook`,
      models: [{ id: "openbot-default", label: "OpenBot Default", provider: "OpenBot", local: true, efforts: ["medium"] }],
    });

    const health = await openbot.detect();
    expect(health.transportState).toBe("ready");
    expect(health.installed).toBe(true);

    const events: ConnectorEvent[] = [];
    for await (const ev of openbot.stream({
      sessionId: "sess-ob",
      turnId: "turn-ob-1",
      model: "openbot-default",
      room: "audience",
      messages: [{ role: "user", content: "status?" }],
    })) {
      events.push(ev);
    }
    expect(lastPayload).toMatchObject({
      sessionId: "sess-ob",
      turnId: "turn-ob-1",
      model: "openbot-default",
      room: "audience",
    });
    expect(events.some((e) => e.type === "delta" && e.text === "OpenBot acknowledges order.")).toBe(true);
    expect(events.at(-1)?.type).toBe("done");

    mode = "sse";
    const sseEvents: ConnectorEvent[] = [];
    for await (const ev of openbot.stream({
      sessionId: "sess-ob",
      turnId: "turn-ob-2",
      model: "openbot-default",
      room: "lair",
      messages: [{ role: "user", content: "stream?" }],
    })) {
      sseEvents.push(ev);
    }
    expect(
      sseEvents
        .filter((e): e is Extract<ConnectorEvent, { type: "delta" }> => e.type === "delta")
        .map((e) => e.text)
        .join(""),
    ).toBe("OpenBot streaming!");
  });

  test("Generic CLI adapter substitutes arg templates and streams plain text or JSON lines", async () => {
    let seenBinary = "";
    let seenArgs: string[] = [];
    const runner = createStubCliRunner({
      stdoutLines: ["line one", JSON.stringify({ type: "delta", text: " + json two" }), JSON.stringify({ type: "done" })],
      onStream(bin, args) {
        seenBinary = bin;
        seenArgs = args;
      },
    });
    const cli = createGenericCliAdapter(
      {
        id: "opencode",
        label: "OpenCode CLI",
        kind: "generic-cli",
        scope: "local",
        binary: "opencode",
        args: ["run", "--model", "{{model}}", "--session", "{{sessionId}}", "{{prompt}}"],
        models: [{ id: "opencode-local", label: "OpenCode Local", provider: "OpenCode", local: true, efforts: ["medium"] }],
      },
      { runner },
    );

    const health = await cli.detect();
    expect(health.transportState).toBe("ready");
    expect(health.version).toBe("1.4.0");

    const deltas: string[] = [];
    for await (const ev of cli.stream({
      sessionId: "s-cli",
      turnId: "t-cli",
      model: "opencode-local",
      room: "lair",
      messages: [{ role: "user", content: "build it" }],
    })) {
      if (ev.type === "delta") deltas.push(ev.text);
    }
    expect(seenBinary).toBe("opencode");
    expect(seenArgs).toEqual(["run", "--model", "opencode-local", "--session", "s-cli", "build it"]);
    expect(deltas.join("")).toBe("line one + json two");
  });

  test("Disabling Hermes, switching primary, routing skips disabled Hermes, and config persists across reload", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-registry-cfg-"));
    const configFile = join(tempDir, "connectors.json");
    const routingFile = join(tempDir, "routing.json");
    const runner = createStubCliRunner();

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return Response.json({ data: [{ id: "grok-3" }] });
      },
    });
    servers.push(server);

    const registry = new ConnectorRegistry({
      adapters: [createHermesAdapter({ runner })],
      configFile,
      routing: { filePath: routingFile },
      runner,
      env: { XAI_API_KEY: "test-key" },
    });

    await registry.addCustomConnector({
      id: "grok",
      label: "Grok (xAI)",
      kind: "openai-http",
      scope: "cloud",
      endpoint: `http://127.0.0.1:${server.port}/v1`,
      apiKeyEnv: "XAI_API_KEY",
      models: [{ id: "grok-3", label: "Grok 3", provider: "xAI", local: false, efforts: ["medium"] }],
    });

    // Disable Hermes completely and set Grok as primary
    expect(await registry.setEnabled("hermes", false)).toBe(true);
    expect(registry.isEnabled("hermes")).toBe(false);
    expect(registry.getPrimaryConnectorId()).toBe("grok");

    const setRes = await registry.setPrimaryConnector("grok");
    expect(setRes.ok).toBe(true);

    // Cannot set disabled Hermes as primary
    const badPrimary = await registry.setPrimaryConnector("hermes");
    expect(badPrimary.ok).toBe(false);

    // Snapshot exposes enabled, custom, primary
    const snap = await registry.snapshot({ probe: true });
    const hermesSnap = snap.find((s) => s.id === "hermes");
    const grokSnap = snap.find((s) => s.id === "grok");
    expect(hermesSnap).toMatchObject({ enabled: false, custom: false, primary: false });
    expect(grokSnap).toMatchObject({ enabled: true, custom: true, primary: true });

    // Routing skips disabled Hermes even if preferredConnectorId is hermes!
    const routeDefault = await registry.resolveRoute({});
    expect(routeDefault.connectorId).toBe("grok");
    expect(routeDefault.modelId).toBe("grok-3");

    const routeAskingHermes = await registry.resolveRoute({
      preferredConnectorId: "hermes",
      preferredModelId: "hermes-caesar",
    });
    expect(routeAskingHermes.connectorId).toBe("grok");

    // Persistence across reload (mode 0600)
    const st = await stat(configFile);
    expect(st.mode & 0o777).toBe(0o600);

    const reloaded = new ConnectorRegistry({
      adapters: [createHermesAdapter({ runner })],
      configFile,
      routing: { filePath: routingFile },
      runner,
      env: { XAI_API_KEY: "test-key" },
    });
    await reloaded.loadConfig();
    expect(reloaded.isEnabled("hermes")).toBe(false);
    expect(reloaded.isCustom("grok")).toBe(true);
    expect(reloaded.getPrimaryConnectorId()).toBe("grok");
    expect(reloaded.get("grok")?.label).toBe("Grok (xAI)");
  });

  test("security hardening: rejects reserved built-in IDs, shell binaries, raw secret apiKeyEnv, CSS injection accent, and bad URLs", async () => {
    const registry = new ConnectorRegistry({
      adapters: [createHermesAdapter({ runner: createStubCliRunner() })],
    });

    // Reserved built-in IDs rejected
    for (const reservedId of ["hermes", "claude", "codex", "agy"]) {
      await expect(
        registry.addCustomConnector({
          id: reservedId,
          label: "Spoof",
          kind: "webhook",
          scope: "local",
          endpoint: "http://127.0.0.1:8080/hook",
          models: [],
        }),
      ).rejects.toThrow("reserved_connector_id");
    }

    // Shell binary rejection (bare and absolute path)
    for (const badBin of ["sh", "bash", "/bin/bash", "/usr/bin/zsh", "cmd.exe", "pwsh", "my tool", "foo\x00bar"]) {
      const res = validateCustomConnectorConfig({
        id: "cli-test",
        label: "CLI Test",
        kind: "generic-cli",
        scope: "local",
        binary: badBin,
        models: [],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("invalid_binary");
    }

    // Non-string or control-char args rejected
    const badArgsType = validateCustomConnectorConfig({
      id: "cli-args",
      label: "CLI Args",
      kind: "generic-cli",
      scope: "local",
      binary: "opencode",
      args: [123 as unknown as string],
      models: [],
    });
    expect(badArgsType.ok).toBe(false);
    const badArgsCtrl = validateCustomConnectorConfig({
      id: "cli-args",
      label: "CLI Args",
      kind: "generic-cli",
      scope: "local",
      binary: "opencode",
      args: ["ok", "bad\x00arg"],
      models: [],
    });
    expect(badArgsCtrl.ok).toBe(false);

    // apiKeyEnv rejects raw secrets like sk-1234
    for (const badEnv of ["sk-1234567890", "XAI-KEY", "123_BAD", "Bearer token"]) {
      const res = validateCustomConnectorConfig({
        id: "grok-bad-env",
        label: "Grok",
        kind: "openai-http",
        scope: "cloud",
        endpoint: "https://api.x.ai/v1",
        apiKeyEnv: badEnv,
        models: [],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("invalid_api_key_env");
    }

    // crew.accent rejects CSS injection payloads
    const badAccent = validateCustomConnectorConfig({
      id: "css-inject",
      label: "CSS Inject",
      kind: "webhook",
      scope: "local",
      endpoint: "http://127.0.0.1:8080/hook",
      models: [],
      crew: { accent: "red; background-image: url(https://evil.test/x)" },
    });
    expect(badAccent.ok).toBe(false);
    if (!badAccent.ok) expect(badAccent.code).toBe("invalid_accent");

    // URL with embedded credentials or query/hash for openai-http rejected
    const credUrl = validateCustomConnectorConfig({
      id: "cred-url",
      label: "Cred URL",
      kind: "openai-http",
      scope: "cloud",
      endpoint: "https://user:pass@api.x.ai/v1",
      models: [],
    });
    expect(credUrl.ok).toBe(false);

    const queryUrl = validateCustomConnectorConfig({
      id: "query-url",
      label: "Query URL",
      kind: "openai-http",
      scope: "cloud",
      endpoint: "https://api.x.ai/v1?foo=bar",
      models: [],
    });
    expect(queryUrl.ok).toBe(false);
  });

  test("HTTP adapters pass redirect: 'error' to fetch and CLI template does not double-expand", async () => {
    const seenRedirects: Array<RequestRedirect | undefined> = [];
    const mockFetch: typeof globalThis.fetch = (async (_input, init) => {
      seenRedirects.push(init?.redirect);
      return Response.json({ choices: [{ message: { content: "ok" } }], reply: "ok" });
    }) as typeof globalThis.fetch;

    const openai = createOpenAiHttpAdapter(
      {
        id: "mock-oai",
        label: "Mock OAI",
        kind: "openai-http",
        scope: "local",
        endpoint: "http://127.0.0.1:19999/v1",
        models: [{ id: "m1", label: "M1", provider: "Mock", local: true, efforts: ["medium"] }],
      },
      { fetch: mockFetch },
    );
    await openai.detect();
    for await (const _ev of openai.stream({
      sessionId: "s",
      turnId: "t",
      model: "m1",
      room: "lair",
      messages: [{ role: "user", content: "hi" }],
    })) {}

    const webhook = createWebhookAdapter(
      {
        id: "mock-wh",
        label: "Mock WH",
        kind: "webhook",
        scope: "local",
        endpoint: "http://127.0.0.1:19999/hook",
        models: [{ id: "w1", label: "W1", provider: "Mock", local: true, efforts: ["medium"] }],
      },
      { fetch: mockFetch },
    );
    await webhook.detect();
    for await (const _ev of webhook.stream({
      sessionId: "s",
      turnId: "t",
      model: "w1",
      room: "lair",
      messages: [{ role: "user", content: "hi" }],
    })) {}

    expect(seenRedirects).toEqual(["error", "error", "error", "error"]);

    // Single-pass template substitution: {{model}} containing {{prompt}} does not double-expand
    let seenArgs: string[] = [];
    const cli = createGenericCliAdapter(
      {
        id: "single-pass",
        label: "Single Pass",
        kind: "generic-cli",
        scope: "local",
        binary: "opencode",
        args: ["--model", "{{model}}", "--prompt", "{{prompt}}"],
        models: [{ id: "{{prompt}}", label: "M", provider: "P", local: true, efforts: ["medium"] }],
      },
      {
        runner: createStubCliRunner({
          onStream(_bin, args) {
            seenArgs = args;
          },
        }),
      },
    );
    for await (const _ev of cli.stream({
      sessionId: "s",
      turnId: "t",
      model: "{{prompt}}",
      room: "lair",
      messages: [{ role: "user", content: "SECRET_PROMPT" }],
    })) {}
    expect(seenArgs).toEqual(["--model", "{{prompt}}", "--prompt", "SECRET_PROMPT"]);
  });

  test("corrupt connectors.json and routing.json recover cleanly without crashing, and updateCustomConnector revokes old egress target", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-corrupt-cfg-"));
    const configFile = join(tempDir, "connectors.json");
    const routingFile = join(tempDir, "routing.json");
    const egressFile = join(tempDir, "egress.json");
    await writeFile(configFile, "{ not valid json !!!");
    await writeFile(routingFile, "{ broken routing json");

    const egress = new EgressPolicyStore({ filePath: egressFile });
    await egress.load();

    const registry = new ConnectorRegistry({
      adapters: [createHermesAdapter({ runner: createStubCliRunner() })],
      configFile,
      routing: { filePath: routingFile },
      egressPolicy: egress,
      runner: createStubCliRunner(),
    });

    const cfg = await registry.loadConfig();
    expect(cfg.version).toBe(1);
    const policy = await registry.routing.load();
    expect(policy.defaultCategory).toBe("default");

    // Add custom connector, allow its egress, then update endpoint -> old target revoked & new target registered disabled
    await registry.addCustomConnector({
      id: "rebind-test",
      label: "Rebind Test",
      kind: "webhook",
      scope: "local",
      endpoint: "http://127.0.0.1:8111/hook",
      models: [],
    });
    await egress.setTarget("127.0.0.1:8111", "connector:rebind-test", true);
    expect(await egress.allows("127.0.0.1:8111", "connector:rebind-test")).toBe(true);

    await registry.updateCustomConnector("rebind-test", {
      endpoint: "http://127.0.0.1:8222/hook",
    });
    expect(await egress.allows("127.0.0.1:8111", "connector:rebind-test")).toBe(false);
    expect(await egress.allows("127.0.0.1:8222", "connector:rebind-test")).toBe(false);
  });
});
