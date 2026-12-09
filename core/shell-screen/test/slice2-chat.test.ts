import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnectorAdapter } from "../../connectors/src/index.ts";
import { createShellServer } from "../src/index.ts";

let server: Awaited<ReturnType<typeof createShellServer>> | undefined;
let dir = "";

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

function stubAdapter(
  id: string,
  opts: {
    egress?: { host: string; trigger: string } | null;
    onDetect?: () => void;
    onStream?: () => void;
  } = {},
): ConnectorAdapter {
  const egress = opts.egress === null ? undefined : opts.egress ?? { host: "127.0.0.1", trigger: `connector:${id}` };
  return {
    id,
    label: `Stub ${id}`,
    protocol: "cli",
    scope: "local",
    minVersion: "0.1.0",
    capabilities: { streaming: true, tools: true, thinking: true, attachments: ["text/*"] },
    crew: {
      id,
      name: id,
      role: { en: "Agent", pl: "Agent" },
      monogram: id.slice(0, 2).toUpperCase(),
      accent: "#175b45",
      defaultRoom: "lair",
    },
    ...(egress ? { egress } : {}),
    async detect() {
      opts.onDetect?.();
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
      return [{ id: `${id}-default`, label: `${id} Default`, provider: "Stub", local: true, efforts: ["low", "medium", "high"] }];
    },
    async *stream(req) {
      opts.onStream?.();
      const prompt = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
      yield { type: "thinking", text: "analyzing" };
      yield { type: "delta", text: `echo:${prompt}` };
      yield { type: "done" };
    },
  };
}

describe("Slice 2 shell-screen integration (connectors + chat + approvals + UI)", () => {
  test("serves chat-ui.js, chat/approvals HTML markup, and default 4 connectors", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s2-ui-"));
    server = await createShellServer({ stateFile: join(dir, "state.json"), host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${server.port}`;

    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="navChat"');
    expect(html).toContain('id="chatView"');
    expect(html).toContain('id="approvalsView"');
    expect(html).toContain('id="motionMode"');
    expect(html).toContain("/src/chat-ui.js");

    const jsRes = await fetch(`${base}/src/chat-ui.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("javascript");
    const jsText = await jsRes.text();
    expect(jsText).toContain("wireChatUi");
    expect(jsText).not.toContain("interface ChatSession");

    // Default registry includes Hermes, Claude, Codex, Agy
    const ids = server.connectors.listAdapters().map((a) => a.id);
    expect(ids).toEqual(["hermes", "claude", "codex", "agy"]);
  });

  test("A-042/A-043 enforces Host and Origin guards on chat and approval routes", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s2-guard-"));
    server = await createShellServer({
      stateFile: join(dir, "state.json"),
      connectors: [stubAdapter("hermes")],
      host: "127.0.0.1",
      port: 0,
    });
    const base = `http://127.0.0.1:${server.port}`;

    const badHost = await fetch(`${base}/api/chat/sessions`, { headers: { host: "evil.invalid" } });
    expect(badHost.status).toBe(403);

    const badOrigin = await fetch(`${base}/api/approvals`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ sessionId: "s1", toolName: "t", actionSummary: "x" }),
    });
    expect(badOrigin.status).toBe(403);
  });

  test("persists chat turns and approvals across shell server restart", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s2-persist-"));
    const stateFile = join(dir, "state.json");
    server = await createShellServer({
      stateFile,
      connectors: [stubAdapter("hermes")],
      host: "127.0.0.1",
      port: 0,
    });
    const base = `http://127.0.0.1:${server.port}`;

    const createRes = await fetch(`${base}/api/chat/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connectorId: "hermes", title: "Persistence Check" }),
    });
    expect(createRes.status).toBe(201);
    const { session } = (await createRes.json()) as { session: { id: string } };

    // Explicitly allow the stub connector's egress target before dispatching the turn
    const allowRes = await fetch(`${base}/api/egress/policy`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "127.0.0.1", trigger: "connector:hermes", enabled: true }),
    });
    expect(allowRes.status).toBe(200);

    const turnRes = await fetch(`${base}/api/chat/sessions/${session.id}/turns`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "remember me" }),
    });
    expect(turnRes.status).toBe(200);
    await server.chatRuntime.waitForIdle(session.id);

    // Submit an approval and approve it always
    const appRes = await fetch(`${base}/api/approvals`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-caesar-role": "agent" },
      body: JSON.stringify({ sessionId: session.id, toolName: "deploy_preview", actionSummary: "Deploy preview" }),
    });
    expect(appRes.status).toBe(201);
    const { approval } = (await appRes.json()) as { approval: { id: string } };

    const decRes = await fetch(`${base}/api/approvals/${approval.id}/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "approve", scope: "always" }),
    });
    expect(decRes.status).toBe(200);

    // Restart shell server on same directory
    await server.close();
    server = await createShellServer({
      stateFile,
      connectors: [stubAdapter("hermes")],
      host: "127.0.0.1",
      port: 0,
    });
    const base2 = `http://127.0.0.1:${server.port}`;

    const loadedSession = (await (await fetch(`${base2}/api/chat/sessions/${session.id}`)).json()) as {
      ok: boolean;
      session: { title: string; messages: Array<{ role: string; content: string }> };
    };
    expect(loadedSession.ok).toBe(true);
    expect(loadedSession.session.title).toBe("Persistence Check");
    expect(loadedSession.session.messages.find((m) => m.role === "assistant")?.content).toBe("echo:remember me");

    const loadedApprovals = (await (await fetch(`${base2}/api/approvals`)).json()) as {
      ok: boolean;
      rules: Array<{ toolName: string }>;
    };
    expect(loadedApprovals.rules.some((r) => r.toolName === "deploy_preview")).toBe(true);
  });

  test("A-044 exposes narrowly scoped /api/secrets status only, never secret values", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s2-secrets-"));
    server = await createShellServer({
      stateFile: join(dir, "state.json"),
      secretsKeyring: false,
      connectors: [stubAdapter("hermes")],
      host: "127.0.0.1",
      port: 0,
    });
    const base = `http://127.0.0.1:${server.port}`;

    // Store a sentinel value server-side; it must never appear in any HTTP response.
    const sentinel = "never-leak-this-sentinel-value";
    await server.secrets.set("probe_test_item", sentinel);

    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="secretsStatusBanner"');

    const statusRes = await fetch(`${base}/api/secrets`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get("cache-control")).toBe("no-store");
    const rawBody = await statusRes.text();
    expect(rawBody).not.toContain(sentinel);
    expect(rawBody).not.toContain("probe_test_item");
    expect(JSON.parse(rawBody)).toEqual({
      ok: true,
      status: {
        backend: "file",
        fallback: true,
        keyringAvailable: false,
        reason: "keyring_disabled",
        permissionsRepaired: false,
      },
    });

    // Narrowly scoped: non-GET, agent role, and subpaths are refused
    const putRes = await fetch(`${base}/api/secrets`, { method: "PUT" });
    expect(putRes.status).toBe(405);
    const agentRes = await fetch(`${base}/api/secrets`, { headers: { "x-caesar-role": "agent" } });
    expect(agentRes.status).toBe(403);
    const subRes = await fetch(`${base}/api/secrets/probe_test_item`);
    expect(subRes.status).toBe(404);
    const badHost = await fetch(`${base}/api/secrets`, { headers: { host: "evil.invalid" } });
    expect(badHost.status).toBe(403);

    // Verify keyring-available status with a stubbed secret-tool runner
    await server.close();
    const store = new Map<string, string>();
    server = await createShellServer({
      stateFile: join(dir, "state.json"),
      secretsRunner: async (argv, input) => {
        if (argv[1] === "--version") return { code: 0, stdout: "secret-tool 1.0", stderr: "" };
        const key = argv.slice(2).filter((a) => !a.startsWith("--label=")).join("|");
        if (argv[1] === "store") {
          store.set(key, input ?? "");
          return { code: 0, stdout: "", stderr: "" };
        }
        if (argv[1] === "lookup") {
          const val = store.get(key);
          return val !== undefined ? { code: 0, stdout: val, stderr: "" } : { code: 1, stdout: "", stderr: "" };
        }
        if (argv[1] === "clear") {
          store.delete(key);
          return { code: 0, stdout: "", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
      connectors: [stubAdapter("hermes")],
      host: "127.0.0.1",
      port: 0,
    });
    const baseKeyring = `http://127.0.0.1:${server.port}`;
    const krRes = await fetch(`${baseKeyring}/api/secrets`);
    expect(krRes.status).toBe(200);
    expect(await krRes.json()).toEqual({
      ok: true,
      status: {
        backend: "keyring",
        fallback: false,
        keyringAvailable: true,
        reason: null,
        permissionsRepaired: false,
      },
    });
  });

  test("A-045 default-deny egress blocks connector callbacks until owner allows, fails closed on missing metadata, and persists across restart", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s2-egress-"));
    const stateFile = join(dir, "state.json");
    let hermesStreams = 0;
    let hermesDetects = 0;
    let undeclaredStreams = 0;

    const makeAdapters = () => [
      stubAdapter("hermes", {
        egress: { host: "api.example.test", trigger: "connector:hermes" },
        onDetect: () => { hermesDetects++; },
        onStream: () => { hermesStreams++; },
      }),
      stubAdapter("undeclared", {
        egress: null,
        onStream: () => { undeclaredStreams++; },
      }),
    ];

    server = await createShellServer({
      stateFile,
      secretsKeyring: false,
      connectors: makeAdapters(),
      host: "127.0.0.1",
      port: 0,
    });
    const base = `http://127.0.0.1:${server.port}`;

    // UI includes the visible egress panel
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="egressPanel"');
    expect(html).toContain('id="egressPolicyList"');

    // Host/Origin and owner-only guards on /api/egress/policy
    expect((await fetch(`${base}/api/egress/policy`, { headers: { host: "evil.invalid" } })).status).toBe(403);
    expect(
      (
        await fetch(`${base}/api/egress/policy`, {
          method: "PUT",
          headers: { "content-type": "application/json", origin: "https://evil.example" },
          body: JSON.stringify({ host: "api.example.test", trigger: "connector:hermes", enabled: true }),
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`${base}/api/egress/policy`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    expect(
      (
        await fetch(`${base}/api/egress/policy`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-caesar-role": "agent" },
          body: JSON.stringify({ host: "api.example.test", trigger: "connector:hermes", enabled: true }),
        })
      ).status,
    ).toBe(403);

    // Fresh install lists registered host+trigger as denied by default
    const initialPolicy = (await (await fetch(`${base}/api/egress/policy`)).json()) as {
      ok: boolean;
      hosts: Array<{ host: string; trigger: string; enabled: boolean }>;
    };
    expect(initialPolicy.ok).toBe(true);
    expect(initialPolicy.hosts).toEqual([
      expect.objectContaining({ host: "api.example.test", trigger: "connector:hermes", enabled: false }),
    ]);

    // Probing while denied must NOT invoke detect()
    const probeDenied = await fetch(`${base}/api/connectors/hermes/probe`, { method: "POST" });
    expect(probeDenied.status).toBe(200);
    expect(hermesDetects).toBe(0);

    // Dispatching a turn while denied must NOT invoke stream()
    const s1 = (
      await (
        await fetch(`${base}/api/chat/sessions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectorId: "hermes" }),
        })
      ).json()
    ) as { session: { id: string } };
    await fetch(`${base}/api/chat/sessions/${s1.session.id}/turns`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "blocked turn" }),
    });
    await server.chatRuntime.waitForIdle(s1.session.id);
    expect(hermesStreams).toBe(0);
    const deniedSession = (await (await fetch(`${base}/api/chat/sessions/${s1.session.id}`)).json()) as {
      session: { messages: Array<{ role: string; error?: { code: string } }> };
    };
    expect(deniedSession.session.messages.some((m) => m.role === "system" && m.error?.code === "egress_denied")).toBe(true);

    // Adapter without declared host+trigger fails closed
    const s2 = (
      await (
        await fetch(`${base}/api/chat/sessions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectorId: "undeclared" }),
        })
      ).json()
    ) as { session: { id: string } };
    await fetch(`${base}/api/chat/sessions/${s2.session.id}/turns`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "missing metadata" }),
    });
    await server.chatRuntime.waitForIdle(s2.session.id);
    expect(undeclaredStreams).toBe(0);
    const undeclaredSession = (await (await fetch(`${base}/api/chat/sessions/${s2.session.id}`)).json()) as {
      session: { messages: Array<{ role: string; error?: { code: string } }> };
    };
    expect(
      undeclaredSession.session.messages.some((m) => m.role === "system" && m.error?.code === "egress_metadata_missing"),
    ).toBe(true);

    // Owner enables exact host+trigger -> now fake connector callback executes!
    const enableRes = await fetch(`${base}/api/egress/policy`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "api.example.test", trigger: "connector:hermes", enabled: true }),
    });
    expect(enableRes.status).toBe(200);

    await fetch(`${base}/api/chat/sessions/${s1.session.id}/turns`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "allowed turn" }),
    });
    await server.chatRuntime.waitForIdle(s1.session.id);
    expect(hermesStreams).toBe(1);

    // Restart preserves the enabled policy
    await server.close();
    server = await createShellServer({
      stateFile,
      secretsKeyring: false,
      connectors: makeAdapters(),
      host: "127.0.0.1",
      port: 0,
    });
    const base2 = `http://127.0.0.1:${server.port}`;
    const reloadedPolicy = (await (await fetch(`${base2}/api/egress/policy`)).json()) as {
      ok: boolean;
      hosts: Array<{ host: string; trigger: string; enabled: boolean }>;
    };
    expect(reloadedPolicy.hosts).toEqual([
      expect.objectContaining({ host: "api.example.test", trigger: "connector:hermes", enabled: true }),
    ]);

    await fetch(`${base2}/api/chat/sessions/${s1.session.id}/turns`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "after restart" }),
    });
    await server.chatRuntime.waitForIdle(s1.session.id);
    expect(hermesStreams).toBe(2);
  });
});
