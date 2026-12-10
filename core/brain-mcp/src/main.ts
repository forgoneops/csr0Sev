// stdio entry for `caesar-brain`. One process per agent: the agent's MCP config sets
//   CAESAR_BRAIN_AGENT=<name>  (must be listed in <vault>/.brain/agents.json)
//   CAESAR_BRAIN_ROOT=<vault>  (default <data dir>/caesar/brain: $XDG_DATA_HOME, %APPDATA% on Windows, else ~/.local/share)
// Messages are newline-delimited JSON-RPC on stdin/stdout; diagnostics go to stderr only.
import { join, resolve } from "node:path";
import { BrainGuard, BrainVault } from "../../brain/src/index.ts";
import { createBrainMcp, parseAgent, RPC } from "./server.ts";
import { caesarDataDir } from "../../platform/src/index.ts";

const MAX_LINE = 4 * 1024 * 1024;

export async function serveStdio(input: ReadableStream<Uint8Array>, write: (line: string) => void, env: Record<string, string | undefined>): Promise<number> {
  const agent = parseAgent(env.CAESAR_BRAIN_AGENT);
  if (!agent) { console.error("caesar-brain: set CAESAR_BRAIN_AGENT to this agent's name (a-z, 0-9, . _ -)"); return 2; }
  const root = resolve(env.CAESAR_BRAIN_ROOT || join(caesarDataDir({ env }), "brain"));
  const vault = new BrainVault({ root });
  const mcp = createBrainMcp({ vault, guard: new BrainGuard(vault), agent });

  let chain: Promise<void> = Promise.resolve(); // one message at a time keeps writes ordered
  const send = (msg: unknown) => write(JSON.stringify(msg) + "\n");
  const onLine = (line: string) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      let msg: unknown;
      try { msg = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: RPC.parse, message: "parse error" } }); return; }
      if (Array.isArray(msg)) { send({ jsonrpc: "2.0", id: null, error: { code: RPC.invalidRequest, message: "batches are not supported" } }); return; }
      try { const res = await mcp.handle(msg); if (res) send(res); }
      catch (e) { console.error("caesar-brain:", (e as Error).message); send({ jsonrpc: "2.0", id: null, error: { code: RPC.internal, message: "internal error" } }); }
    });
  };

  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of input) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) { onLine(buffer.slice(0, nl)); buffer = buffer.slice(nl + 1); }
    if (buffer.length > MAX_LINE) { send({ jsonrpc: "2.0", id: null, error: { code: RPC.invalidRequest, message: "message too large" } }); buffer = ""; }
  }
  onLine(buffer);
  await chain;
  return 0;
}

if (import.meta.main) {
  process.exit(await serveStdio(Bun.stdin.stream(), line => process.stdout.write(line), process.env));
}
