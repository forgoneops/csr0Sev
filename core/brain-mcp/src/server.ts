// B-035: one MCP server, `caesar-brain`, for every agent. Each process serves exactly one agent
// identity and every tool goes through the Brain guard (B-031..B-034), failing closed.
// Owner actions (accept, grants, access, sync, curator) are deliberately not exposed to agents.
import { BrainError, notePath, type BrainGuard, type BrainVault, type NoteMeta } from "../../brain/src/index.ts";

export const SERVER_INFO = { name: "caesar-brain", version: "0.1.0" } as const;
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const AGENT = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_TEXT = 512 * 1024;

export type JsonRpcId = string | number;
export type JsonRpcRequest = { jsonrpc: "2.0"; id?: JsonRpcId | null; method: string; params?: unknown };
export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId | null; error: { code: number; message: string; data?: unknown } };
export type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

export const RPC = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

/** Agent names are data from the policy file, never a fixed list; this only checks the shape. */
export function parseAgent(raw: string | undefined): string | null {
  const name = raw?.trim().toLowerCase() ?? "";
  return AGENT.test(name) ? name : null;
}

type Args = Record<string, unknown>;
type Tool = {
  name: string; description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; destructiveHint: false; idempotentHint: boolean; openWorldHint: false };
  run(args: Args): Promise<Record<string, unknown>>;
};

class ToolError extends Error {
  constructor(readonly code: string, readonly detail?: string) { super(detail ? `${code}: ${detail}` : code); }
}

const str = (args: Args, key: string, opts: { optional?: boolean; max?: number } = {}): string | undefined => {
  const v = args[key];
  if (v === undefined && opts.optional) return undefined;
  if (typeof v !== "string" || (!opts.optional && !v.trim())) throw new ToolError("invalid_params", key);
  if (Buffer.byteLength(v, "utf8") > (opts.max ?? MAX_TEXT)) throw new ToolError("invalid_params", `${key}_too_large`);
  return v;
};
/** Required string that may be empty (note bodies). */
const text = (args: Args, key: string): string => {
  const v = args[key];
  if (typeof v !== "string") throw new ToolError("invalid_params", key);
  if (Buffer.byteLength(v, "utf8") > MAX_TEXT) throw new ToolError("invalid_params", `${key}_too_large`);
  return v;
};
const prop = (description: string) => ({ type: "string", description });

export type BrainMcpOptions = { vault: BrainVault; guard: BrainGuard; agent: string; clock?: () => Date };

export function createBrainMcp(options: BrainMcpOptions) {
  const { vault, guard } = options;
  const parsed = parseAgent(options.agent);
  if (!parsed) throw new Error("invalid agent name");
  const agent: string = parsed;
  const clock = options.clock ?? vault.clock;

  /** Policy must be readable and list this agent, or every tool is refused (B-034). */
  async function requireListed() {
    const access = await guard.access();
    if (!access.ok) throw new ToolError("policy_unreadable");
    if (!access.agents.some(a => a.name === agent)) throw new ToolError("denied", `agent ${agent} is not in the Brain access policy`);
  }
  const readable = async (metas: NoteMeta[]) => {
    const out: NoteMeta[] = [];
    for (const m of metas) if (await guard.canRead(agent, m.path)) out.push(m);
    return out;
  };
  async function mustRead(rel: string) {
    const path = notePath(rel);
    if (!(await guard.canRead(agent, path))) throw new ToolError("denied", path);
    return path;
  }

  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
  const rw = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

  const tools: Tool[] = [
    {
      name: "brain_list", description: "List notes this agent may read, optionally inside one folder.",
      inputSchema: { type: "object", properties: { dir: prop("Vault folder, e.g. notes/projects") }, additionalProperties: false }, annotations: ro,
      async run(a) { return { notes: await readable(await vault.list({ dir: str(a, "dir", { optional: true }) })) }; },
    },
    {
      name: "brain_search", description: "Search titles, paths and text of notes this agent may read.",
      inputSchema: { type: "object", properties: { q: prop("Search text") }, required: ["q"], additionalProperties: false }, annotations: ro,
      async run(a) { return { notes: await readable(await vault.search(str(a, "q", { max: 1024 })!)) }; },
    },
    {
      name: "brain_read", description: "Read one note (Markdown) this agent may read.",
      inputSchema: { type: "object", properties: { path: prop("Note path ending in .md") }, required: ["path"], additionalProperties: false }, annotations: ro,
      async run(a) {
        const path = await mustRead(str(a, "path")!);
        const note = await vault.read(path);
        if (!note) throw new ToolError("not_found", path);
        return { note };
      },
    },
    {
      name: "brain_links", description: "Links from and backlinks to a note, limited to notes this agent may read.",
      inputSchema: { type: "object", properties: { path: prop("Note path ending in .md") }, required: ["path"], additionalProperties: false }, annotations: ro,
      async run(a) {
        const path = await mustRead(str(a, "path")!);
        const keep = async (links: { from: string; to: string }[]) => {
          const out = [];
          for (const l of links) if (await guard.canRead(agent, l.from) && await guard.canRead(agent, l.to)) out.push(l);
          return out;
        };
        return { links: await keep(await vault.links(path)), backlinks: await keep(await vault.backlinks(path)) };
      },
    },
    {
      name: "brain_graph", description: "Memory map of real [[links]] between notes this agent may read.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: ro,
      async run() {
        const g = await vault.graph();
        const ok = new Set<string>();
        for (const n of g.nodes) if (await guard.canRead(agent, n.id)) ok.add(n.id);
        return { nodes: g.nodes.filter(n => ok.has(n.id)), edges: g.edges.filter(e => ok.has(e.from) && ok.has(e.to)) };
      },
    },
    {
      name: "brain_propose", description: "Propose a full new version of a note the owner keeps. Nothing is written until the owner accepts.",
      inputSchema: { type: "object", properties: { path: prop("Note path ending in .md"), content: prop("Full proposed Markdown") }, required: ["path", "content"], additionalProperties: false }, annotations: rw,
      async run(a) {
        const p = await guard.propose(agent, str(a, "path")!, text(a, "content"));
        return { proposal: { id: p.id, note: p.note, baseHash: p.baseHash, status: p.status, diff: p.diff } };
      },
    },
    {
      name: "brain_proposals", description: "Status of this agent's own proposals.",
      inputSchema: { type: "object", properties: { status: { type: "string", enum: ["pending", "accepted", "rejected", "conflict"] } }, additionalProperties: false }, annotations: ro,
      async run(a) {
        const status = str(a, "status", { optional: true });
        if (status && !["pending", "accepted", "rejected", "conflict"].includes(status)) throw new ToolError("invalid_params", "status");
        const mine = (await guard.listProposals(status as never)).filter(p => p.agent === agent);
        return { proposals: mine.map(p => ({ id: p.id, note: p.note, status: p.status, createdAt: p.createdAt })) };
      },
    },
    {
      name: "brain_write", description: "Write a signed note in this agent's own folder (agents/<name>/), Inbox/, Daily/, or a note the owner granted. Owner notes are refused: use brain_propose.",
      inputSchema: { type: "object", properties: { path: prop("Note path ending in .md"), content: prop("Markdown body; the signature is added") }, required: ["path", "content"], additionalProperties: false }, annotations: rw,
      async run(a) {
        const path = notePath(str(a, "path")!);
        const content = text(a, "content");
        if (!(await guard.canWrite(agent, path))) throw new ToolError("owner_note", `${path}: use brain_propose`);
        return await vault.write(path, content, { writer: agent, sign: true });
      },
    },
    {
      name: "brain_daily", description: "Append a line to today's (or a given day's) Daily note.",
      inputSchema: { type: "object", properties: { append: prop("Text to append"), date: prop("YYYY-MM-DD, default today") }, required: ["append"], additionalProperties: false }, annotations: rw,
      async run(a) {
        const date = str(a, "date", { optional: true }) ?? clock().toISOString().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ToolError("invalid_params", "date");
        if (!(await guard.canWrite(agent, `Daily/${date}.md`))) throw new ToolError("denied", `Daily/${date}.md`);
        return await vault.daily(date, { writer: agent, append: str(a, "append")! });
      },
    },
    {
      name: "brain_inbox", description: "Drop a signed note into Inbox/ for the owner to file.",
      inputSchema: { type: "object", properties: { name: prop("Short title"), content: prop("Markdown") }, required: ["name", "content"], additionalProperties: false }, annotations: rw,
      async run(a) {
        if (!(await guard.canWrite(agent, "Inbox/probe.md"))) throw new ToolError("denied", "Inbox/");
        return await vault.drop(str(a, "name", { max: 200 })!, text(a, "content"), agent);
      },
    },
  ];
  const byName = new Map(tools.map(t => [t.name, t]));

  async function callTool(name: string, args: Args): Promise<ToolResult> {
    const tool = byName.get(name);
    if (!tool) throw Object.assign(new Error(`unknown tool ${name}`), { rpc: RPC.invalidParams });
    try {
      await vault.init();
      await requireListed();
      const data = await tool.run(args);
      return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
    } catch (error) {
      // Tool failures are results the model can read, not protocol errors. Only fixed codes and paths go out.
      const code = error instanceof ToolError || error instanceof BrainError ? error.code : "brain_failed";
      const detail = error instanceof ToolError || error instanceof BrainError ? error.detail : undefined;
      const data = { error: code, ...(detail ? { detail } : {}) };
      return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: true };
    }
  }

  let initialized = false;

  /** Handles one JSON-RPC message. Returns null for notifications. */
  async function handle(message: unknown): Promise<JsonRpcResponse | null> {
    const m = message as Partial<JsonRpcRequest> | null;
    const id = m && typeof m === "object" && (typeof m.id === "string" || typeof m.id === "number") ? m.id : null;
    const isNotification = !!m && typeof m === "object" && !("id" in m);
    const error = (code: number, msg: string): JsonRpcResponse => ({ jsonrpc: "2.0", id, error: { code, message: msg } });
    if (!m || typeof m !== "object" || Array.isArray(m) || m.jsonrpc !== "2.0" || typeof m.method !== "string") {
      return isNotification ? null : error(RPC.invalidRequest, "invalid request");
    }
    if (isNotification) return null; // notifications/initialized, notifications/cancelled: nothing to answer
    const params = (m.params ?? {}) as Record<string, unknown>;
    if (typeof params !== "object" || Array.isArray(params)) return error(RPC.invalidParams, "params must be an object");
    switch (m.method) {
      case "initialize": {
        const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        initialized = true;
        return { jsonrpc: "2.0", id, result: {
          protocolVersion: (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: `Caesar Brain for agent "${agent}". Read within your policy; change owner notes only with brain_propose.`,
        } };
      }
      case "ping": return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        if (!initialized) return error(RPC.invalidRequest, "not initialized");
        return { jsonrpc: "2.0", id, result: { tools: tools.map(({ run: _run, ...t }) => t) } };
      case "tools/call": {
        if (!initialized) return error(RPC.invalidRequest, "not initialized");
        const args = params.arguments ?? {};
        if (typeof params.name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) return error(RPC.invalidParams, "name and arguments required");
        try { return { jsonrpc: "2.0", id, result: await callTool(params.name, args as Args) }; }
        catch (e) { return error((e as { rpc?: number }).rpc ?? RPC.internal, (e as Error).message); }
      }
      default: return error(RPC.methodNotFound, `method not found: ${m.method}`);
    }
  }

  return { agent, tools: tools.map(t => t.name), handle, callTool };
}
export type BrainMcp = ReturnType<typeof createBrainMcp>;
