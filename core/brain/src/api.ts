// The Brain's HTTP API, mounted by the shell screen at /api/brain.
// Agents identify themselves with `x-caesar-agent` and are held to the guard; the owner is not.
import { BrainError, type BrainVault } from "./vault.ts";
import type { AgentPolicy, BrainGuard } from "./guard.ts";
import type { BrainCurator } from "./curator.ts";
import type { BrainSync } from "./sync.ts";

export type BrainApiDeps = { vault: BrainVault; guard: BrainGuard; sync: BrainSync; curator: BrainCurator };
export type BrainApiOptions = { authorize?: (request: Request) => boolean | Promise<boolean> };

const MAX_BODY = 2 * 1024 * 1024;
const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const fail = (status: number, error: string, detail?: string) => json({ ok: false, error, ...(detail ? { detail } : {}) }, status);

const statusFor = (code: BrainError["code"]): number =>
  code === "not_found" ? 404
  : code === "denied" || code === "owner_note" ? 403
  : code === "conflict" ? 409
  : code === "credential_in_note" ? 422
  : code === "invalid_path" || code === "invalid_request" ? 400
  : 500;

function toResponse(error: unknown): Response {
  if (error instanceof BrainError) return fail(statusFor(error.code), error.code, error.detail);
  return fail(500, "brain_failed");
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY) throw new BrainError("invalid_request", "too_large");
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("object");
    return parsed as Record<string, unknown>;
  } catch { throw new BrainError("invalid_request", "body"); }
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export function createBrainApi(deps: BrainApiDeps, options: BrainApiOptions = {}) {
  const { vault, guard, sync, curator } = deps;
  const agentOf = (request: Request) => request.headers.get("x-caesar-agent")?.trim().toLowerCase() || null;
  const ownerOnly = (request: Request) => {
    if (agentOf(request)) throw new BrainError("denied", "owner_only");
  };

  return async function brainApi(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/brain")) return null;
    const path = url.pathname.slice("/api/brain".length).replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();
    try {
      if (options.authorize && !(await options.authorize(request))) return fail(401, "locked");
      await vault.init();

      // --- read routes --------------------------------------------------
      if (method === "GET" && path === "/status") {
        const [notes, proposals, grants, syncStatus, curatorStatus, commits] = await Promise.all([
          vault.list(), guard.listProposals("pending"), guard.listGrants(), sync.status(), curator.status(), vault.commits(),
        ]);
        return json({ ok: true, status: {
          notes: notes.length,
          proposals: proposals.length,
          activeGrants: grants.grants.filter(g => !g.expired).length,
          sync: syncStatus,
          curator: { lastScan: curatorStatus.lastScan, config: curatorStatus.config },
          lastCommit: commits.at(-1) ?? null,
        } });
      }
      if (method === "GET" && path === "/notes") {
        const notes = url.searchParams.get("q") ? await vault.search(url.searchParams.get("q")!) : await vault.list({ q: url.searchParams.get("q") ?? undefined, dir: url.searchParams.get("dir") ?? undefined });
        return json({ ok: true, notes });
      }
      if (method === "GET" && path === "/note") {
        const rel = url.searchParams.get("path");
        if (!rel) return fail(400, "invalid_request", "path");
        const note = await vault.read(rel);
        if (!note) return fail(404, "not_found", rel);
        const agent = agentOf(request);
        if (agent && !(await guard.canRead(agent, rel))) return fail(403, "denied", `${agent}:${rel}`);
        return json({ ok: true, note });
      }
      if (method === "GET" && path === "/links") {
        const rel = url.searchParams.get("path");
        if (!rel) return fail(400, "invalid_request", "path");
        return json({ ok: true, links: await vault.links(rel), backlinks: await vault.backlinks(rel) });
      }
      if (method === "GET" && path === "/graph") return json({ ok: true, ...(await vault.graph()) });
      if (method === "GET" && path === "/proposals") {
        const status = url.searchParams.get("status") ?? undefined;
        return json({ ok: true, proposals: await guard.listProposals(status as never) });
      }
      if (method === "GET" && path.startsWith("/proposals/")) {
        const proposal = await guard.proposal(path.slice("/proposals/".length));
        return proposal ? json({ ok: true, proposal }) : fail(404, "not_found");
      }
      if (method === "GET" && path === "/grants") return json(await guard.listGrants());
      if (method === "GET" && path === "/access") return json(await guard.access());
      if (method === "GET" && path === "/curator") return json({ ok: true, ...(await curator.status()) });
      if (method === "GET" && path === "/sync/status") return json({ ok: true, ...(await sync.status()) });

      // --- writes -------------------------------------------------------
      if (method === "PUT" && path === "/note") {
        const input = await body(request);
        const rel = str(input.path), content = str(input.content);
        if (!rel || content === null) return fail(400, "invalid_request", "path/content");
        const agent = agentOf(request);
        if (agent) {
          if (!(await guard.canWrite(agent, rel))) return fail(403, "owner_note", rel);
          return json({ ok: true, ...(await vault.write(rel, content, { writer: agent, sign: true })) });
        }
        return json({ ok: true, ...(await vault.write(rel, content, { writer: "owner" })) });
      }
      if (method === "POST" && path === "/proposals") {
        const input = await body(request);
        const rel = str(input.path), content = str(input.content);
        const agent = str(input.agent)?.toLowerCase() ?? agentOf(request);
        if (!rel || content === null || !agent) return fail(400, "invalid_request", "path/content/agent");
        return json({ ok: true, proposal: await guard.propose(agent, rel, content) }, 201);
      }
      if (method === "POST" && /^\/proposals\/[^/]+\/(accept|reject)$/.test(path)) {
        ownerOnly(request);
        const [, , id, action] = path.split("/") as [string, string, string, "accept" | "reject"];
        if (action === "accept") {
          const result = await guard.accept(id);
          return json({ ok: true, ...result }, result.applied ? 200 : 409);
        }
        return json({ ok: true, proposal: await guard.reject(id) });
      }
      if (method === "POST" && path === "/grants") {
        ownerOnly(request);
        const input = await body(request);
        const agent = str(input.agent), note = str(input.note), minutes = Number(input.minutes ?? 60);
        if (!agent || !note) return fail(400, "invalid_request", "agent/note");
        return json({ ok: true, grant: await guard.grant({ agent: agent.toLowerCase(), note, minutes }) }, 201);
      }
      if (method === "DELETE" && path.startsWith("/grants/")) {
        ownerOnly(request);
        const removed = await guard.revokeGrant(path.slice("/grants/".length));
        return removed ? json({ ok: true }) : fail(404, "not_found");
      }
      if (method === "PUT" && path === "/access") {
        ownerOnly(request);
        const input = await body(request);
        const agents = input.agents as AgentPolicy[];
        if (!Array.isArray(agents)) return fail(400, "invalid_request", "agents");
        return json(await guard.setAccess(agents.map(a => ({
          name: String(a?.name ?? "").toLowerCase(), read: a?.read ?? [], write: a?.write ?? [],
        }))));
      }
      if (method === "POST" && path === "/curator/scan") {
        ownerOnly(request);
        return json({ ok: true, ...(await curator.scan()) });
      }
      if (method === "POST" && path === "/curator/dismiss") {
        ownerOnly(request);
        const input = await body(request);
        const id = str(input.id);
        if (!id) return fail(400, "invalid_request", "id");
        await curator.dismiss(id);
        return json({ ok: true });
      }
      if (method === "PUT" && path === "/sync/settings") {
        ownerOnly(request);
        const input = await body(request);
        return json({ ok: true, ...(await sync.setSettings({
          role: input.role as never, device: input.device as never, peerRoot: input.peerRoot as never,
        })) });
      }
      if (method === "POST" && path === "/sync/run") {
        ownerOnly(request);
        return json({ ok: true, ...(await sync.run()) });
      }
      if (method === "POST" && path === "/daily") {
        const input = await body(request);
        const date = str(input.date) ?? new Date().toISOString().slice(0, 10);
        const agent = agentOf(request);
        return json({ ok: true, ...(await vault.daily(date, { writer: agent ?? "owner", append: str(input.append) ?? undefined })) });
      }
      if (method === "POST" && path === "/inbox") {
        const input = await body(request);
        const agent = agentOf(request);
        const name = str(input.name), content = str(input.content);
        if (!agent || !name || content === null) return fail(400, "invalid_request", "agent/name/content");
        return json({ ok: true, ...(await vault.drop(name, content, agent)) }, 201);
      }
      return fail(404, "not_found");
    } catch (error) {
      return toResponse(error);
    }
  };
}
