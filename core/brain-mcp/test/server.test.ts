import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BrainGuard, BrainVault, verifySigned } from "../../brain/src/index.ts";
import { createBrainMcp, PROTOCOL_VERSIONS, RPC, type BrainMcp, type ToolResult } from "../src/server.ts";

let root = "";
let now = new Date("2026-12-07T12:00:00.000Z");
let vault: BrainVault, guard: BrainGuard;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "caesar-brain-mcp-"));
  now = new Date("2026-12-07T12:00:00.000Z");
  vault = new BrainVault({ root, clock: () => now });
  guard = new BrainGuard(vault);
  await vault.init();
  await vault.write("notes/a.md", "# Alpha\nSee [[b]] and [[plan]].\n", { writer: "owner" });
  await vault.write("notes/b.md", "# Beta\nBack to [[a]].\n", { writer: "owner" });
  await vault.write("private/plan.md", "# Plan\nOwner only.\n", { writer: "owner" });
  await guard.setAccess([
    { name: "claude", read: ["notes/**", "Inbox/**", "Daily/**", "agents/**"], write: [] },
    { name: "codex", read: ["notes/a.md"], write: [] },
  ]);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function open(agent: string): Promise<BrainMcp> {
  const mcp = createBrainMcp({ vault, guard, agent });
  const init = await mcp.handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  expect(init && "result" in init).toBe(true);
  return mcp;
}
async function call(mcp: BrainMcp, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  if (!res || !("result" in res)) throw new Error("protocol error: " + JSON.stringify(res));
  const r = res.result as ToolResult;
  expect(JSON.parse(r.content[0]!.text)).toEqual(r.structuredContent!); // text and structured agree
  return { error: r.isError ? (r.structuredContent as { error: string }).error : null, data: r.structuredContent as any };
}

const ARGS: Record<string, Record<string, unknown>> = {
  brain_list: {}, brain_search: { q: "alpha" }, brain_read: { path: "notes/a.md" }, brain_links: { path: "notes/a.md" },
  brain_graph: {}, brain_propose: { path: "notes/a.md", content: "# Alpha\nchanged\n" }, brain_proposals: {},
  brain_write: { path: "agents/AGENT/log.md", content: "hello" }, brain_daily: { append: "- did a thing" },
  brain_inbox: { name: "Idea", content: "a thought" },
};

describe("MCP protocol", () => {
  test("initialize negotiates the version and names the server", async () => {
    const mcp = createBrainMcp({ vault, guard, agent: "Claude" });
    expect(mcp.agent).toBe("claude");
    const res = await mcp.handle({ jsonrpc: "2.0", id: "x", method: "initialize", params: { protocolVersion: "1999-01-01" } }) as any;
    expect(res.result.serverInfo.name).toBe("caesar-brain");
    expect(res.result.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
    expect(res.result.capabilities).toEqual({ tools: { listChanged: false } });
    const older = await mcp.handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2024-11-05" } }) as any;
    expect(older.result.protocolVersion).toBe("2024-11-05");
  });

  test("tools are refused before initialize; errors use JSON-RPC codes; notifications get no reply", async () => {
    const mcp = createBrainMcp({ vault, guard, agent: "claude" });
    expect((await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any).error.code).toBe(RPC.invalidRequest);
    expect(await mcp.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    await mcp.handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} });
    expect((await mcp.handle({ jsonrpc: "2.0", id: 3, method: "nope" }) as any).error.code).toBe(RPC.methodNotFound);
    expect((await mcp.handle({ id: 4, method: "ping" }) as any).error.code).toBe(RPC.invalidRequest);
    expect((await mcp.handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "brain_nope", arguments: {} } }) as any).error.code).toBe(RPC.invalidParams);
    expect((await mcp.handle({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "brain_read", arguments: [] } }) as any).error.code).toBe(RPC.invalidParams);
    expect(await mcp.handle({ jsonrpc: "2.0", id: 7, method: "ping" })).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  });

  test("tools/list exposes agent tools with schemas and never owner actions", async () => {
    const res = await (await open("claude")).handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any;
    const names = res.result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual(Object.keys(ARGS).sort());
    for (const t of res.result.tools) { expect(t.inputSchema.type).toBe("object"); expect(t.description.length).toBeGreaterThan(10); expect("run" in t).toBe(false); }
    expect(names.some((n: string) => /accept|reject|grant|access|sync|curator/.test(n))).toBe(false);
  });

  test("an invalid agent name cannot start the server", () => {
    for (const bad of ["", " ", "../x", "a b", "x".repeat(65)]) expect(() => createBrainMcp({ vault, guard, agent: bad })).toThrow();
  });
});

describe("B-035: every tool answers for an allowed agent and is refused for a denied one", () => {
  for (const [tool, raw] of Object.entries(ARGS)) {
    test(tool, async () => {
      const args = JSON.parse(JSON.stringify(raw).replace("AGENT", "claude"));
      const ok = await call(await open("claude"), tool, args);
      expect(ok.error).toBeNull();
      const denied = await call(await open("hermes"), tool, JSON.parse(JSON.stringify(raw).replace("AGENT", "hermes")));
      expect(denied.error).toBe("denied");
    });
  }
});

describe("B-034: per-agent read policy, fail closed", () => {
  test("listing, search, graph and links only show readable notes", async () => {
    const codex = await open("codex");
    expect((await call(codex, "brain_list")).data.notes.map((n: any) => n.path)).toEqual(["notes/a.md"]);
    expect((await call(codex, "brain_search", { q: "owner only" })).data.notes).toEqual([]);
    const graph = (await call(codex, "brain_graph")).data;
    expect(graph.nodes.map((n: any) => n.id)).toEqual(["notes/a.md"]);
    expect(graph.edges).toEqual([]);
    const links = (await call(codex, "brain_links", { path: "notes/a.md" })).data;
    expect(links).toEqual({ links: [], backlinks: [] });
    expect((await call(codex, "brain_read", { path: "notes/b.md" })).error).toBe("denied");
    const claude = (await call(await open("claude"), "brain_links", { path: "notes/a.md" })).data;
    expect(claude.links).toEqual([{ from: "notes/a.md", to: "notes/b.md" }]); // private/plan.md stays hidden
  });

  test("an unreadable policy file blocks every tool", async () => {
    await writeFile(join(root, ".brain", "agents.json"), "{ broken");
    const claude = await open("claude");
    for (const [tool, args] of Object.entries(ARGS)) expect((await call(claude, tool, JSON.parse(JSON.stringify(args).replace("AGENT", "claude")))).error).toBe("policy_unreadable");
  });

  test("path escapes are refused", async () => {
    const claude = await open("claude");
    for (const path of ["../outside.md", "/etc/passwd", ".brain/agents.json", "notes/x.txt"]) {
      expect((await call(claude, "brain_read", { path })).error).toBe("invalid_path");
      expect((await call(claude, "brain_write", { path, content: "x" })).error).toBe("invalid_path");
    }
  });

  test("bad arguments are tool errors, not crashes", async () => {
    const claude = await open("claude");
    expect((await call(claude, "brain_read", {})).error).toBe("invalid_params");
    expect((await call(claude, "brain_search", { q: 5 })).error).toBe("invalid_params");
    expect((await call(claude, "brain_daily", { append: "x", date: "tomorrow" })).error).toBe("invalid_params");
    expect((await call(claude, "brain_write", { path: "agents/claude/x.md", content: "x".repeat(600 * 1024) })).error).toBe("invalid_params");
  });
});

describe("B-031..B-033: owner notes, proposals, grants", () => {
  test("an agent write to an owner note is refused and the note is untouched; a proposal with a diff appears", async () => {
    const claude = await open("claude");
    const before = await readFile(join(root, "notes/a.md"), "utf8");
    expect((await call(claude, "brain_write", { path: "notes/a.md", content: "overwrite" })).error).toBe("owner_note");
    expect(await readFile(join(root, "notes/a.md"), "utf8")).toBe(before);
    const p = (await call(claude, "brain_propose", { path: "notes/a.md", content: "# Alpha\nbetter\n" })).data.proposal;
    expect(p.status).toBe("pending");
    expect(p.diff).toContain("+better");
    expect(await readFile(join(root, "notes/a.md"), "utf8")).toBe(before);
    expect((await call(await open("codex"), "brain_proposals")).data.proposals).toEqual([]); // only own proposals
    expect((await call(claude, "brain_proposals", { status: "pending" })).data.proposals.map((x: any) => x.id)).toEqual([p.id]);
    expect((await call(await open("codex"), "brain_propose", { path: "notes/b.md", content: "x" })).error).toBe("denied");
  });

  test("a proposal accepted after the note changed is a conflict (base hash)", async () => {
    const p = (await call(await open("claude"), "brain_propose", { path: "notes/b.md", content: "# Beta v2\n" })).data.proposal;
    await vault.write("notes/b.md", "# Beta edited by owner\n", { writer: "owner" });
    const res = await guard.accept(p.id);
    expect(res.applied).toBe(false);
    expect((await call(await open("claude"), "brain_proposals", { status: "conflict" })).data.proposals).toHaveLength(1);
  });

  test("own folder, Inbox and Daily writes are signed with the agent's name and committed as that writer", async () => {
    const claude = await open("claude");
    expect((await call(claude, "brain_write", { path: "agents/claude/log.md", content: "# Log\n" })).error).toBeNull();
    const drop = (await call(claude, "brain_inbox", { name: "Great idea!", content: "body" })).data;
    expect(drop.path).toBe("Inbox/great-idea.md");
    expect((await call(claude, "brain_daily", { append: "- note" })).data.path).toBe("Daily/2026-12-07.md");
    const key = await vault.key();
    for (const p of ["agents/claude/log.md", "Inbox/great-idea.md", "Daily/2026-12-07.md"])
      expect(verifySigned(await readFile(join(root, p), "utf8"), key)).toEqual({ ok: true, agent: "claude" });
    const writers = (await vault.commits()).filter(c => c.writer === "claude").map(c => c.note);
    expect(writers).toEqual(["agents/claude/log.md", "Inbox/great-idea.md", "Daily/2026-12-07.md"]);
    expect((await call(await open("codex"), "brain_write", { path: "agents/claude/x.md", content: "x" })).error).toBe("owner_note");
  });

  test("a grant allows writing one owner note until it expires; a broken grants file grants nothing", async () => {
    const claude = await open("claude");
    await guard.grant({ agent: "claude", note: "notes/b.md", minutes: 10 });
    expect((await call(claude, "brain_write", { path: "notes/b.md", content: "# Beta granted\n" })).error).toBeNull();
    now = new Date(now.getTime() + 11 * 60_000);
    expect((await call(claude, "brain_write", { path: "notes/b.md", content: "late" })).error).toBe("owner_note");
    now = new Date("2026-12-07T12:00:00.000Z");
    await writeFile(join(root, ".brain", "grants.json"), "not json");
    expect((await call(claude, "brain_write", { path: "notes/b.md", content: "x" })).error).toBe("owner_note");
  });

  test("B-037: credential-like content is refused and nothing is written", async () => {
    const res = await call(await open("claude"), "brain_write", { path: "agents/claude/k.md", content: "key sk-" + "a".repeat(30) });
    expect(res.error).toBe("credential_in_note");
    expect(await vault.read("agents/claude/k.md")).toBeNull();
  });
});

describe("stdio transport", () => {
  const main = resolve(import.meta.dir, "../src/main.ts");
  async function run(env: Record<string, string>, lines: string[]) {
    const proc = Bun.spawn(["bun", main], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", HOME: root, ...env } });
    proc.stdin.write(lines.join("\n") + "\n"); await proc.stdin.end();
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { out, err, code };
  }

  test("newline-delimited JSON-RPC: every stdout line is a JSON-RPC message, bad input gets an error", async () => {
    const { out, code } = await run({ CAESAR_BRAIN_AGENT: "claude", CAESAR_BRAIN_ROOT: root }, [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      "{not json",
      JSON.stringify([{ jsonrpc: "2.0", id: 9, method: "ping" }]),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "brain_read", arguments: { path: "notes/a.md" } } }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "brain_read", arguments: { path: "private/plan.md" } } }),
    ]);
    expect(code).toBe(0);
    const msgs = out.trim().split("\n").map(l => JSON.parse(l));
    expect(msgs.every(m => m.jsonrpc === "2.0")).toBe(true);
    expect(msgs.map(m => m.id)).toEqual([1, null, null, 2, 3]);
    expect(msgs[1].error.code).toBe(RPC.parse);
    expect(msgs[2].error.code).toBe(RPC.invalidRequest);
    expect(msgs[3].result.structuredContent.note.title).toBe("Alpha");
    expect(msgs[4].result.isError).toBe(true);
  });

  test("refuses to start without an agent identity", async () => {
    const { out, err, code } = await run({ CAESAR_BRAIN_ROOT: root }, []);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("CAESAR_BRAIN_AGENT");
  });
});
