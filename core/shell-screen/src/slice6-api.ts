import type { ModuleHost } from "../../modules/src/index.ts";
import type { BoardStore, TaskStatus } from "../../../modules/caesar-board/src/index.ts";
import { syncRosterManagedBlock, type CrewStore } from "../../../modules/caesar-crew/src/index.ts";
import {
  TerminalAccessError,
  type TerminalManager,
  type TerminalPlacement,
  type TerminalSplitCount,
} from "../../../modules/caesar-terminal/src/index.ts";
import { catalog as widgetCatalog, render as renderWidget } from "../../../modules/caesar-widgets/src/index.ts";
import { installedList as marketplaceInstalled, search as marketplaceSearch } from "../../../modules/caesar-marketplace/src/index.ts";
import type { ConnectorRegistry } from "../../connectors/src/index.ts";

export interface Slice6ApiDeps {
  modules: ModuleHost;
  board: BoardStore;
  crew: CrewStore;
  terminal: TerminalManager;
  connectors?: ConnectorRegistry;
  clock?: () => Date;
  authorize: (request: Request) => boolean | Promise<boolean>;
}

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const fail = (status: number, error: string) => json({ ok: false, error }, status);

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const text = await request.text();
  if (text.length > 64 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createSlice6Api(deps: Slice6ApiDeps) {
  return async function slice6Api(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    const isSlice6Path =
      path === "/api/modules" ||
      path.startsWith("/api/modules/") ||
      path === "/api/board" ||
      path.startsWith("/api/board/") ||
      path === "/api/crew" ||
      path.startsWith("/api/crew/") ||
      path === "/api/terminal" ||
      path.startsWith("/api/terminal/") ||
      path === "/api/widgets" ||
      path.startsWith("/api/widgets/") ||
      path === "/api/marketplace" ||
      path.startsWith("/api/marketplace/");
    if (!isSlice6Path) return null;

    const isOwner = await deps.authorize(request);

    // A-276: Terminal is strictly owner-only (never open to agents, no PIN)
    if (path === "/api/terminal" || path.startsWith("/api/terminal/")) {
      if (!isOwner) return fail(403, "terminal_owner_only");
      try {
        if (path === "/api/terminal" && method === "GET") {
          return json({ ok: true, terminal: await deps.terminal.getState("owner") });
        }
        if (path === "/api/terminal/sessions" && method === "POST") {
          const b = (await readJson(request)) ?? {};
          const session = await deps.terminal.createSession("owner", {
            title: typeof b.title === "string" ? b.title : undefined,
            cwd: typeof b.cwd === "string" ? b.cwd : undefined,
          });
          return json({ ok: true, session, terminal: await deps.terminal.getState("owner") }, 201);
        }
        const writeMatch = path.match(/^\/api\/terminal\/sessions\/([^/]+)\/write$/);
        if (writeMatch && method === "POST") {
          const b = await readJson(request);
          if (!b || typeof b.text !== "string") return fail(400, "invalid_request");
          const session = await deps.terminal.appendOutput("owner", decodeURIComponent(writeMatch[1]!), b.text);
          if (!session) return fail(404, "not_found");
          return json({ ok: true, session, terminal: await deps.terminal.getState("owner") });
        }
        if (path === "/api/terminal/layout" && method === "PATCH") {
          const b = await readJson(request);
          if (!b) return fail(400, "invalid_request");
          if (typeof b.placement === "string") {
            await deps.terminal.setPlacement("owner", b.placement as TerminalPlacement);
          }
          if (typeof b.hidden === "boolean") {
            await deps.terminal.setHidden("owner", b.hidden);
          }
          if (typeof b.split === "number") {
            await deps.terminal.setSplit("owner", b.split as TerminalSplitCount);
          }
          if (b.resize && typeof b.resize === "object") {
            const r = b.resize as { paneIndex?: unknown; deltaPercent?: unknown };
            if (typeof r.paneIndex === "number" && typeof r.deltaPercent === "number") {
              await deps.terminal.resizeSplit("owner", r.paneIndex, r.deltaPercent);
            }
          }
          if (b.exitSplit === true) {
            await deps.terminal.exitSplit("owner");
          }
          if (typeof b.saveLayout === "string" && b.saveLayout.trim()) {
            await deps.terminal.saveLayout("owner", b.saveLayout);
          }
          if (typeof b.loadLayout === "string" && b.loadLayout.trim()) {
            await deps.terminal.loadLayout("owner", b.loadLayout);
          }
          return json({ ok: true, terminal: await deps.terminal.getState("owner") });
        }
        return fail(404, "not_found");
      } catch (err: unknown) {
        if (err instanceof TerminalAccessError) return fail(err.code === "terminal_owner_only" ? 403 : 400, err.code);
        return fail(400, err instanceof Error ? err.message : "terminal_error");
      }
    }

    // Modules listing & owner toggle
    if (path === "/api/modules" && method === "GET") {
      return json({ ok: true, modules: deps.modules.list() });
    }
    const modToggle = path.match(/^\/api\/modules\/([^/]+)\/toggle$/);
    if (modToggle && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.enabled !== "boolean") return fail(400, "invalid_request");
      const res = await deps.modules.setEnabled(decodeURIComponent(modToggle[1]!), b.enabled);
      if (!res.ok) return fail(res.code === "not_found" ? 404 : 422, res.code);
      return json({ ok: true, module: res.module });
    }

    // Board endpoints
    if (path === "/api/board" && method === "GET") {
      return json({ ok: true, executorConnected: deps.board.hasRunner(), board: await deps.board.getState() });
    }
    if (path === "/api/board/tasks" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.title !== "string" || !b.title.trim()) return fail(400, "invalid_request");
      const task = await deps.board.addTask(b.title, typeof b.assignee === "string" ? b.assignee : undefined);
      return json({ ok: true, task, board: await deps.board.getState() }, 201);
    }
    const taskMatch = path.match(/^\/api\/board\/tasks\/([^/]+)$/);
    if (taskMatch && method === "PATCH") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b) return fail(400, "invalid_request");
      const task = await deps.board.updateTask(decodeURIComponent(taskMatch[1]!), {
        title: typeof b.title === "string" ? b.title : undefined,
        status: typeof b.status === "string" ? (b.status as TaskStatus) : undefined,
        assignee: typeof b.assignee === "string" ? b.assignee : undefined,
      });
      if (!task) return fail(404, "not_found");
      return json({ ok: true, task, board: await deps.board.getState() });
    }
    if (path === "/api/board/runs" && method === "POST") {
      const b = await readJson(request);
      if (!b || typeof b.label !== "string" || typeof b.agentId !== "string") return fail(400, "invalid_request");
      const run = await deps.board.registerRun({
        label: b.label,
        agentId: b.agentId,
        machine: typeof b.machine === "string" ? b.machine : undefined,
      });
      return json({ ok: true, run, board: await deps.board.getState() }, 201);
    }
    const runStop = path.match(/^\/api\/board\/runs\/([^/]+)\/stop$/);
    if (runStop && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const run = await deps.board.stopRun(decodeURIComponent(runStop[1]!));
      if (!run) return fail(404, "not_found");
      return json({ ok: true, run, board: await deps.board.getState() });
    }
    const runComplete = path.match(/^\/api\/board\/runs\/([^/]+)\/complete$/);
    if (runComplete && method === "POST") {
      // Run completion MUST come from the trusted injected BoardOrderRunner callback, never an HTTP request body.
      return fail(403, "executor_provenance_required");
    }
    if (path === "/api/board/notes" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.text !== "string" || !b.text.trim()) return fail(400, "invalid_request");
      const note = await deps.board.addStickyNote(b.text, typeof b.color === "string" ? b.color : undefined);
      return json({ ok: true, note, board: await deps.board.getState() }, 201);
    }
    if (path === "/api/board/orders" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.title !== "string" || !b.title.trim()) return fail(400, "invalid_request");
      const defaultAgent = deps.connectors?.getPrimaryConnectorId() ?? "primary";
      const order = await deps.board.createOrder(
        b.title,
        typeof b.targetAgent === "string" && b.targetAgent.trim() ? b.targetAgent : defaultAgent,
        b.payload && typeof b.payload === "object" && !Array.isArray(b.payload) ? (b.payload as Record<string, unknown>) : {},
      );
      return json({ ok: true, order, board: await deps.board.getState() }, 201);
    }
    const orderDispatch = path.match(/^\/api\/board\/orders\/([^/]+)\/dispatch$/);
    if (orderDispatch && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const res = await deps.board.dispatchOrder(decodeURIComponent(orderDispatch[1]!));
      if (!res.dispatched) {
        if (res.reason === "executor_not_connected") {
          return json({ ok: false, error: "executor_not_connected", order: res.order, board: await deps.board.getState() }, 503);
        }
        return fail(res.reason === "not_found" ? 404 : 409, res.reason);
      }
      return json({ ok: true, order: res.order, run: res.run, board: await deps.board.getState() });
    }

    // Crew endpoints
    if (path === "/api/crew" && method === "GET") {
      return json({ ok: true, crew: await deps.crew.getState() });
    }
    if (path === "/api/crew/hire" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.name !== "string" || typeof b.roleId !== "string") return fail(400, "invalid_request");
      try {
        const member = await deps.crew.hire({
          name: b.name,
          roleId: b.roleId,
          connectorId: typeof b.connectorId === "string" ? b.connectorId : undefined,
          room: b.room === "audience" ? "audience" : "lair",
        });
        return json({ ok: true, member, crew: await deps.crew.getState() }, 201);
      } catch (err: unknown) {
        return fail(422, err instanceof Error ? err.message : "invalid_request");
      }
    }
    const crewMemberMatch = path.match(/^\/api\/crew\/([^/]+)$/);
    if (crewMemberMatch && method === "PATCH") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.name !== "string" || !b.name.trim()) return fail(400, "invalid_request");
      const member = await deps.crew.rename(decodeURIComponent(crewMemberMatch[1]!), b.name);
      if (!member) return fail(404, "not_found");
      return json({ ok: true, member, crew: await deps.crew.getState() });
    }
    const crewAction = path.match(/^\/api\/crew\/([^/]+)\/(retire|restore)$/);
    if (crewAction && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const id = decodeURIComponent(crewAction[1]!);
      const member = crewAction[2] === "retire" ? await deps.crew.retire(id) : await deps.crew.restore(id);
      if (!member) return fail(404, "not_found");
      return json({ ok: true, member, crew: await deps.crew.getState() });
    }
    if (path === "/api/crew/sync-roster" && method === "POST") {
      if (!isOwner) return fail(403, "owner_only");
      const b = await readJson(request);
      if (!b || typeof b.prompt !== "string") return fail(400, "invalid_request");
      const state = await deps.crew.getState();
      return json({ ok: true, prompt: syncRosterManagedBlock(b.prompt, state.members) });
    }

    // Live Widgets endpoints (caesar-widgets)
    if ((path === "/api/widgets" || path === "/api/widgets/render") && method === "GET") {
      if (deps.modules.get("caesar-widgets")?.status !== "enabled") {
        return fail(503, "module_disabled");
      }
      const lang = url.searchParams.get("lang") === "pl" ? "pl" : "en";
      const focus = url.searchParams.get("focus") === "1";
      const now = (deps.clock ?? (() => new Date()))().toISOString();
      const agents = deps.connectors
        ? deps.connectors.listAdapters().map((a) => ({
            label: a.label,
            state: deps.connectors?.getCachedHealth(a.id)?.transportState ?? "unknown",
          }))
        : undefined;
      const sources = { now, ...(agents ? { agents } : {}) };
      const views = [
        renderWidget({ kind: "clock", id: "clock-main", settings: { timeZone: "UTC", seconds: false } }, sources, lang, focus),
        renderWidget({ kind: "agents", id: "agents-main", settings: { provenOnly: false } }, sources, lang, focus),
        renderWidget({ kind: "system", id: "system-main" }, sources, lang, focus),
        renderWidget({ kind: "note", id: "note-main", settings: { text: "" } }, sources, lang, focus),
      ];
      return json({ ok: true, catalog: widgetCatalog(lang), views });
    }

    // Marketplace endpoints (caesar-marketplace)
    if (path === "/api/marketplace" && method === "GET") {
      if (deps.modules.get("caesar-marketplace")?.status !== "enabled") {
        return fail(503, "module_disabled");
      }
      const lang = url.searchParams.get("lang") === "pl" ? "pl" : "en";
      const query = url.searchParams.get("q") ?? "";
      const mods = deps.modules.list();
      const index = mods.map((m) => ({
        id: m.manifest.id,
        kind: "module" as const,
        name: m.manifest.name,
        version: m.manifest.version,
        summary: m.manifest.description ?? { en: m.manifest.name, pl: m.manifest.name },
        rights: m.manifest.grants,
        sha256: m.manifest.sha256,
      }));
      const installed = mods.map((m) => ({ id: m.manifest.id, version: m.manifest.version }));
      return json({
        ok: true,
        ...marketplaceSearch({ index, installed, query, lang }),
        installed: marketplaceInstalled({ index, installed, lang }),
      });
    }

    return fail(404, "not_found");
  };
}
