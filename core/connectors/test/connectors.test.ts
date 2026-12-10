import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConnectorRegistry,
  RoutingStore,
  createAgyAdapter,
  createClaudeAdapter,
  createCodexAdapter,
  createHermesAdapter,
  validateAttachmentsForAdapter,
  type CliRunner,
  type ConnectorAdapter,
  type ConnectorEvent,
} from "../src/index.ts";

let tempDir = "";

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

function createFakeRunner(opts: {
  versionStdout?: string;
  versionExit?: number;
  notFound?: boolean;
  authExit?: number;
  lines?: string[];
  streamError?: Error;
}): CliRunner {
  return {
    async exec(_binary, args) {
      if (args.includes("--version")) {
        if (opts.notFound) return { exitCode: 127, stdout: "", stderr: "not found", notFound: true };
        return { exitCode: opts.versionExit ?? 0, stdout: opts.versionStdout ?? "2.3.1\n", stderr: "" };
      }
      return { exitCode: opts.authExit ?? 0, stdout: "ok\n", stderr: opts.authExit ? "signed out" : "" };
    },
    async *streamLines() {
      if (opts.streamError) throw opts.streamError;
      for (const line of opts.lines ?? [
        JSON.stringify({ type: "thinking", text: "checking context" }),
        JSON.stringify({ type: "delta", text: "hello from adapter" }),
        JSON.stringify({ type: "done" }),
      ]) {
        yield line;
      }
    },
  };
}

describe("core/connectors contract suite (A-030..A-035)", () => {
  const factories: Array<[string, (runner: CliRunner) => ConnectorAdapter]> = [
    ["hermes", (runner) => createHermesAdapter({ runner })],
    ["claude", (runner) => createClaudeAdapter({ runner })],
    ["codex", (runner) => createCodexAdapter({ runner })],
    ["agy", (runner) => createAgyAdapter({ runner })],
  ];

  for (const [name, factory] of factories) {
    test(`A-030 uniform adapter contract passes for ${name}`, async () => {
      const adapter = factory(createFakeRunner({}));
      expect(adapter.id).toBe(name);
      expect(["acp", "mcp", "cli", "http"]).toContain(adapter.protocol);
      expect(adapter.crew.defaultRoom).toBe("lair");

      const health = await adapter.detect();
      expect(health.installed).toBe(true);
      expect(health.signedIn).toBe(true);
      // A-002: only a real test turn earns proven=true
      expect(health.proven).toBe(false);
      expect(health.transportState).toBe("ready");
      expect(health.version).toBe("2.3.1");

      const models = await adapter.models();
      expect(models.length).toBeGreaterThan(0);

      const events: ConnectorEvent[] = [];
      for await (const ev of adapter.stream({
        sessionId: "s-1",
        turnId: "t-1",
        model: models[0]!.id,
        room: "lair",
        messages: [{ role: "user", content: "ping" }],
      })) {
        events.push(ev);
      }
      expect(events.some((e) => e.type === "delta" && e.text === "hello from adapter")).toBe(true);
      expect(events.some((e) => e.type === "done")).toBe(true);
    });
  }

  test("A-002 detection reports installed, signed-out, and missing states separately", async () => {
    const missing = createClaudeAdapter({ runner: createFakeRunner({ notFound: true }) });
    const hMissing = await missing.detect();
    expect(hMissing.installed).toBe(false);
    expect(hMissing.signedIn).toBe(false);
    expect(hMissing.transportState).toBe("not_installed");

    const signedOut = createClaudeAdapter({ runner: createFakeRunner({ authExit: 1 }) });
    const hSignedOut = await signedOut.detect();
    expect(hSignedOut.installed).toBe(true);
    expect(hSignedOut.signedIn).toBe(false);
    expect(hSignedOut.proven).toBe(false);
    expect(hSignedOut.transportState).toBe("signed_out");
  });

  test("A-031 unknown or too-old runtime version is reported, never guessed", async () => {
    const unknownVer = createHermesAdapter({ runner: createFakeRunner({ versionStdout: "hermes custom-dev-build" }) });
    const h1 = await unknownVer.detect();
    expect(h1.transportState).toBe("version_unsupported");
    expect(h1.version).toBeNull();
    expect(h1.detail).toContain("unrecognized version");

    const oldVer = createClaudeAdapter({ runner: createFakeRunner({ versionStdout: "claude 0.4.2" }) });
    const h2 = await oldVer.detect();
    expect(h2.transportState).toBe("version_unsupported");
    expect(h2.version).toBe("0.4.2");
  });

  test("A-035 connected-but-useless state triggers within one failing call", async () => {
    const registry = new ConnectorRegistry({
      adapters: [createHermesAdapter({ runner: createFakeRunner({}) })],
    });
    const initial = await registry.probe("hermes");
    expect(initial?.transportState).toBe("ready");

    const degraded = registry.recordTransportFailure("hermes", "HTTP 502 bridge error");
    expect(degraded?.transportState).toBe("connected_useless");
    expect(degraded?.proven).toBe(false);
    expect(registry.uselessConnectorIds().has("hermes")).toBe(true);

    // Re-probing still reports connected_useless until a call actually succeeds
    const rechecked = await registry.probe("hermes");
    expect(rechecked?.transportState).toBe("connected_useless");

    const recovered = registry.recordTransportSuccess("hermes");
    expect(recovered?.transportState).toBe("ready");
    expect(recovered?.proven).toBe(true);
  });

  test("A-032 / A-033 / A-034 routing data overrides, route records, and concurrent atomic writes", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-routing-"));
    const routingFile = join(tempDir, "routing.json");
    const store = new RoutingStore({ filePath: routingFile });

    // A-034: two concurrent writes both survive in our own store
    await Promise.all([
      store.upsertCategory({
        id: "review",
        label: "Code Review",
        chain: [{ connectorId: "codex", modelId: "gpt-5-codex" }],
      }),
      store.upsertCategory({
        id: "ops",
        label: "Ops",
        chain: [{ connectorId: "hermes", modelId: "hermes-caesar" }],
      }),
    ]);

    const reloaded = new RoutingStore({ filePath: routingFile });
    const policy = await reloaded.load();
    expect(policy.categories.review?.chain[0]?.connectorId).toBe("codex");
    expect(policy.categories.ops?.chain[0]?.connectorId).toBe("hermes");

    const fileStat = await stat(routingFile);
    expect(fileStat.mode & 0o777).toBe(0o600);
    const raw = await readFile(routingFile, "utf8");
    expect(JSON.parse(raw).categories.review.label).toBe("Code Review");

    // A-032 + A-033: prepareRoute picks the overridden chain and stays "prepared"
    const prepared = await reloaded.prepareRoute({ category: "review" });
    expect(prepared.connectorId).toBe("codex");
    expect(prepared.status).toBe("prepared");
    expect(prepared.finishedAt).toBeUndefined();

    const failed = reloaded.markRouteFailed(prepared, "provider_timeout");
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("provider_timeout");
  });

  test("real Claude Code and Codex CLI streams parse into deltas, with the CLI flags they require", async () => {
    const seen: string[][] = [];
    const runner = (lines: string[]): CliRunner => ({
      ...createFakeRunner({}),
      async *streamLines(_binary, args) {
        seen.push(args);
        yield* lines;
      },
    });
    const collect = async (adapter: ConnectorAdapter, model: string) => {
      const out: ConnectorEvent[] = [];
      for await (const ev of adapter.stream({ sessionId: "s", turnId: "t", model, room: "lair", messages: [{ role: "user", content: "hi" }] })) out.push(ev);
      return out;
    };

    const claude = await collect(createClaudeAdapter({ runner: runner([
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } } }),
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "lo" } } }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Hello" }] } }),
    ]) }), "claude-sonnet-4");
    expect(claude.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("")).toBe("Hello");
    expect(seen[0]).toEqual(expect.arrayContaining(["--verbose", "--include-partial-messages"]));
    expect(seen[0]![seen[0]!.indexOf("--model") + 1]).toBe("sonnet");

    const codex = await collect(createCodexAdapter({ runner: runner([
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } }),
      JSON.stringify({ type: "turn.failed", error: { message: "boom" } }),
    ]) }), "gpt-5-codex");
    expect(codex.some((e) => e.type === "delta" && e.text === "ok")).toBe(true);
    expect(codex.some((e) => e.type === "error" && e.error.cause === "boom")).toBe(true);
    expect(seen[1]).toContain("--skip-git-repo-check");
    expect(seen[1]).not.toContain("--model");
  });

  test("A-014 refuses unsupported attachments before sending", () => {
    const codex = createCodexAdapter({ runner: createFakeRunner({}) });
    const refused = validateAttachmentsForAdapter(codex, [
      { id: "att-1", name: "photo.png", mimeType: "image/png", sizeBytes: 1024 },
    ]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe("attachment_unsupported");
      expect(refused.error.cause).toContain("image/png");
    }

    const accepted = validateAttachmentsForAdapter(codex, [
      { id: "att-2", name: "notes.txt", mimeType: "text/plain", sizeBytes: 120 },
    ]);
    expect(accepted.ok).toBe(true);
  });
});
