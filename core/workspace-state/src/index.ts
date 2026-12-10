import { mkdir, readFile, rename, rm, stat, writeFile, open, realpath, readdir } from "node:fs/promises";
import { dirname, basename, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import * as core from "../../workspaces/src/index.ts";
import type { State, Device, Preset } from "../../workspaces/src/index.ts";
import { caesarDataDir } from "../../platform/src/index.ts";

type Change = Record<string, any> & { type: string };
type IO = {
  readFile: typeof readFile; rename: typeof rename; rm: typeof rm; stat: typeof stat;
  writeFile: typeof writeFile; open: typeof open; mkdir: typeof mkdir; realpath: typeof realpath; readdir: typeof readdir;
};
export type ServerOptions = {
  stateFile?: string; host?: string; port?: number; allowRemote?: boolean;
  authorize?: (request: Request) => boolean | Promise<boolean>;
  initial?: () => State; available?: () => Iterable<string>; clock?: () => Date; io?: Partial<IO>;
  fallback?: (request: Request) => Response | Promise<Response>;
  apiFallback?: (request: Request) => Response | null | Promise<Response | null>;
};
export class WorkspaceStorageError extends Error {
  constructor(public code: string, public path: string, cause?: unknown) {
    super(`${code}: ${path}`, { cause }); this.name = "WorkspaceStorageError";
  }
}
const locks = new Set<string>();
const initial = (): State => ({ version: 0, active: "main", boards: [{ id: "main", name: "Main", layouts: { desktop: [], tablet: [], phone: [] } }] });
const funcs: Record<string, string> = { createBoard:"createBoard", renameBoard:"renameBoard", deleteBoard:"deleteBoard", selectBoard:"selectBoard", selectBoardById:"selectBoardById", addItem:"addItem", moveItem:"moveItem", resizeItem:"resizeItem", removeItem:"removeItem", swapItem:"swapItem", resetLayout:"resetLayout", moveWidgetToBoard:"moveWidgetToBoard", addCaesarBoards:"addCaesarBoards" };
const changeKeys: Record<string, ReadonlySet<string>> = {
  createBoard: new Set(["type", "id", "name"]),
  renameBoard: new Set(["type", "id", "name"]),
  deleteBoard: new Set(["type", "id"]),
  selectBoard: new Set(["type", "position"]),
  selectBoardById: new Set(["type", "id"]),
  addItem: new Set(["type", "board", "device", "id", "preset"]),
  moveItem: new Set(["type", "board", "device", "id", "x", "y"]),
  resizeItem: new Set(["type", "board", "device", "id", "w", "h"]),
  removeItem: new Set(["type", "board", "device", "id"]),
  swapItem: new Set(["type", "board", "device", "id", "direction"]),
  resetLayout: new Set(["type", "board", "device", "base"]),
  moveWidgetToBoard: new Set(["type", "from", "to", "id", "preset"]),
  addCaesarBoards: new Set(["type"]),
};
const devices = new Set(["desktop", "tablet", "phone"]);
function errorResponse(status: number, error: string, state?: State) {
  return Response.json({ ok: false, error, ...(state ? { state } : {}) }, { status });
}
function isLoopback(host: string) { return host === "127.0.0.1" || host === "localhost" || host === "::1"; }

export async function createWorkspaceServer(options: ServerOptions = {}) {
  const host = options.host ?? "127.0.0.1";
  if (!isLoopback(host) && !options.allowRemote) throw new WorkspaceStorageError("remote_bind_requires_opt_in", host);
  if (!isLoopback(host) && options.allowRemote && !options.authorize) throw new WorkspaceStorageError("remote_requires_guard", host);
  let file = resolve(options.stateFile ?? join(caesarDataDir(), "workspaces.json"));
  const io: IO = { readFile, rename, rm, stat, writeFile, open, mkdir, realpath, readdir, ...options.io };
  await io.mkdir(dirname(file), { recursive: true });
  const canonical = await io.realpath(file).catch((e: any) => {
    if (e?.code !== "ENOENT") throw e;
    return io.realpath(dirname(file)).then(p => resolve(p, basename(file)));
  });
  file = canonical;
  if (locks.has(canonical)) throw new WorkspaceStorageError("storage_in_use", canonical);
  locks.add(canonical);
  let state: State;
  let corrupt: Array<{ kind: "invalid_json"; path: string }> = [];
  try {
    let entries: string[];
    try { entries = await io.readdir(dirname(file)); }
    catch (e: any) {
      if (e?.code === "ENOENT") entries = [];
      else throw new WorkspaceStorageError("storage_read_failed", dirname(file), e);
    }
    corrupt = entries.filter((n: string) => n.startsWith(`${basename(file)}.corrupt-`)).map((n: string) => ({kind:"invalid_json",path:resolve(dirname(file),n)}));
    let raw: string, exists = true;
    try { raw = await io.readFile(file, "utf8") as string; }
    catch (e: any) {
      if (e?.code === "ENOENT") { state = (options.initial ?? initial)(); exists = false; }
      else throw new WorkspaceStorageError("storage_read_failed", file, e);
      raw = "";
    }
    if (exists) {
      try { state = core.loadState(JSON.parse(raw)); }
      catch (parseError) {
        let stamp = (options.clock?.() ?? new Date()).toISOString().replaceAll(":", "-");
        let backup = `${file}.corrupt-${stamp}`, suffix = 0;
        while (true) { try { await io.stat(backup); backup = `${file}.corrupt-${stamp}.${++suffix}`; } catch (e: any) { if (e?.code === "ENOENT") break; throw e; } }
        try { await io.rename(file, backup); }
        catch (e) { throw new WorkspaceStorageError("storage_recovery_failed", file, e); }
        corrupt.push({ kind: "invalid_json", path: backup }); state = (options.initial ?? initial)();
      }
    }
  } catch (e) { locks.delete(canonical); throw e; }
  let mutex = Promise.resolve();
  const withLock = async <T>(fn: () => Promise<T>): Promise<T> => { const prior = mutex; let release!: () => void; mutex = new Promise<void>(r => release = r); await prior; try { return await fn(); } finally { release(); } };
  const persist = async (next: State, onCommit: () => void): Promise<boolean> => {
    const temp = `${file}.tmp-${randomUUID()}`;
    let h: Awaited<ReturnType<typeof open>> | undefined;
    try {
      h = await io.open(temp, "wx", 0o600);
      await h.writeFile(JSON.stringify(next)); await h.sync(); await h.close(); h = undefined;
      await io.rename(temp, file);
      onCommit();
      try { const dir = await io.open(dirname(file), "r"); try { await dir.sync(); } finally { await dir.close(); } return false; }
      catch { return true; }
    } catch (e) {
      try { await h?.close(); } catch {} try { await io.rm(temp, { force: true }); } catch {}
      throw new WorkspaceStorageError("storage_write_failed", file, e);
    }
  };
  let server: ReturnType<typeof Bun.serve>;
  try { server = Bun.serve({ hostname: host, port: options.port ?? 0, fetch: async req => {
    const url = new URL(req.url), loop = isLoopback(host);
    const hostHeader = host.includes(":") ? `[${host}]` : host;
    const expectedHosts = new Set([`${hostHeader}:${server.port}`, `localhost:${server.port}`, `127.0.0.1:${server.port}`, `[::1]:${server.port}`]);
    if (loop && !expectedHosts.has(req.headers.get("host") ?? "")) return errorResponse(403,"host_forbidden");
    const origin = req.headers.get("origin");
    if (origin && origin !== `http://${hostHeader}:${server.port}` && origin !== `http://localhost:${server.port}` && origin !== `http://127.0.0.1:${server.port}` && origin !== `http://[::1]:${server.port}`) return errorResponse(403,"origin_forbidden");
    if (options.authorize) {
      try { if (!await options.authorize(req)) return errorResponse(401, "locked"); }
      catch { return errorResponse(500, "guard_failed"); }
    }
    if (req.method === "GET" && url.pathname === "/api/workspaces/state") return Response.json({ ok:true, state, recovery:[...corrupt,...(state.loadRecovery ?? [])] });
    if (url.pathname.startsWith("/api/") && url.pathname !== "/api/workspaces/change" && options.apiFallback) {
      const apiRes = await options.apiFallback(req);
      if (apiRes) return apiRes;
    }
    if (req.method === "GET" && !url.pathname.startsWith("/api/") && options.fallback) return options.fallback(req);
    if (req.method !== "POST" || url.pathname !== "/api/workspaces/change") return errorResponse(404,"not_found");
    if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers.get("content-type") ?? "")) return errorResponse(400,"invalid_request");
    const len = Number(req.headers.get("content-length") ?? 0);
    if (len > 256*1024) return errorResponse(413,"too_large");
    let body: any; try { const txt = await req.text(); if (new TextEncoder().encode(txt).length > 256*1024) return errorResponse(413,"too_large"); body = JSON.parse(txt); } catch { return errorResponse(400,"invalid_request"); }
    return withLock(async () => {
      if (!body || Array.isArray(body) || typeof body !== "object" || Object.keys(body).some(k => k !== "baseVersion" && k !== "change") || !Number.isInteger(body.baseVersion) || !body.change || Array.isArray(body.change) || typeof body.change !== "object" || typeof body.change.type !== "string" || !Object.hasOwn(funcs, body.change.type) || Object.keys(body.change).some(k => !changeKeys[body.change.type].has(k))) return errorResponse(400,"invalid_request");
      if (body.baseVersion !== state.version) return errorResponse(409,"conflict",state);
      const c: Change = { ...body.change, baseVersion: body.baseVersion };
      let result: any;
      try {
        if (["addItem","moveItem","resizeItem","removeItem","swapItem","resetLayout"].includes(c.type)) {
          if (!devices.has(c.device)) return errorResponse(400,"invalid_request");
          c.available = options.available?.() ?? [];
        }
        if (c.type === "moveWidgetToBoard") c.available = options.available?.() ?? [];
        result = (core as any)[funcs[c.type]](state,c);
      } catch {
        return errorResponse(400,"invalid_request");
      }
      if (!result.ok) return errorResponse(result.error === "not_found" ? 404 : result.error === "conflict" ? 409 : 422,result.error,state);
      if (result.state === state || (result.state.version === state.version && JSON.stringify(result.state) === JSON.stringify(state))) return Response.json({ ok:true,...result });
      let warning: boolean; try { warning = await persist(result.state,()=>{state=result.state;}); } catch { return errorResponse(500,"storage_write_failed",state); }
      return Response.json({ ok:true,...result,...(warning ? { durabilityWarning:"directory_sync_failed" } : {}) });
    });
  }}); } catch (e) { locks.delete(canonical); throw e; }
  return { server, host, address: server.hostname, port: server.port, stateFile: file, async close() { server.stop(true); await mutex; locks.delete(canonical); } };
}
