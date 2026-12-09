import type { ModuleHost } from "../../modules/src/index.ts";
import type {
  ActivityMemoryStore,
  ClipboardHistoryStore,
  ComputerUseController,
  ScribeEngine,
  UniversalSearchIndex,
} from "../../../modules/caesar-desktop/src/index.ts";
import {
  evaluatePrivacyAdGate,
  type AiActivityLog,
  type LicenseComplianceRegistry,
  type LocalEngineRegistry,
} from "../../../modules/caesar-engines/src/index.ts";
import {
  parseSettings as parseVoiceSettings,
  type VoiceService,
} from "../../../modules/caesar-voice/src/index.ts";
import {
  planStory,
  preview as previewStory,
  type RenderQueue,
  type StoryPlan,
} from "../../../modules/caesar-media/src/index.ts";
import type { createCaesarIntegrations, ProviderId } from "../../../modules/caesar-integrations/src/index.ts";

export interface Slice8ApiDeps {
  modules: ModuleHost;
  memory: ActivityMemoryStore;
  scribe: ScribeEngine;
  clipboard: ClipboardHistoryStore;
  search: UniversalSearchIndex;
  cua: ComputerUseController;
  engines: LocalEngineRegistry;
  licenses: LicenseComplianceRegistry;
  activityLog: AiActivityLog;
  voice: VoiceService;
  media: RenderQueue;
  integrations: ReturnType<typeof createCaesarIntegrations>;
  authorize: (request: Request) => boolean | Promise<boolean>;
}

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const fail = (status: number, error: string) => json({ ok: false, error }, status);

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const text = await request.text();
  if (text.length > 128 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createSlice8Api(deps: Slice8ApiDeps) {
  return async function slice8Api(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    const isDesktop = path === "/api/desktop" || path.startsWith("/api/desktop/");
    const isEngines = path === "/api/engines" || path.startsWith("/api/engines/");
    const isVoice = path === "/api/voice" || path.startsWith("/api/voice/");
    const isMedia = path === "/api/media" || path.startsWith("/api/media/");
    const isIntegrations = path === "/api/integrations" || path.startsWith("/api/integrations/");
    if (!isDesktop && !isEngines && !isVoice && !isMedia && !isIntegrations) return null;

    const isOwner = await deps.authorize(request);
    if (!isOwner) return fail(403, "owner_only");

    // ── Caesar Desktop (B-001..B-004, B-009, B-011, B-020, B-021, B-027, CUA) ─
    if (isDesktop) {
      if (deps.modules.get("caesar-desktop")?.status !== "enabled") {
        return fail(503, "module_disabled");
      }

      if (path === "/api/desktop" && method === "GET") {
        return json({
          ok: true,
          memory: await deps.memory.getState(),
          clipboard: await deps.clipboard.getState(),
          scribe: {
            modelConnected: deps.scribe.hasModelDriver(),
            mutedRules: deps.scribe.getMutedRules(),
          },
          cua: deps.cua.getStatus(),
        });
      }

      if (path === "/api/desktop/cua" && method === "GET") {
        return json({
          ok: true,
          cua: deps.cua.getStatus(),
          audit: deps.cua.listAudit(),
        });
      }

      if (path === "/api/desktop/cua/enable" && method === "POST") {
        const b = (await readJson(request)) ?? {};
        if (b.enabled === false) {
          deps.cua.disable();
        } else {
          deps.cua.enable();
        }
        return json({ ok: true, cua: deps.cua.getStatus() });
      }

      if (path === "/api/desktop/cua/stop" && method === "POST") {
        const b = (await readJson(request)) ?? {};
        const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim() : "Owner emergency stop";
        deps.cua.emergencyStop(reason);
        return json({ ok: true, stopped: true, cua: deps.cua.getStatus() });
      }

      if (path === "/api/desktop/memory/pause" && method === "POST") {
        const b = await readJson(request);
        if (!b || typeof b.paused !== "boolean") return fail(400, "invalid_request");
        const memory = await deps.memory.setPaused(b.paused);
        return json({ ok: true, memory });
      }

      if (path === "/api/desktop/memory/blocked-apps" && method === "POST") {
        const b = await readJson(request);
        if (!b || !Array.isArray(b.apps)) return fail(400, "invalid_request");
        const apps = b.apps.filter((a): a is string => typeof a === "string");
        const memory = await deps.memory.setBlockedApps(apps);
        return json({ ok: true, memory });
      }

      if (path === "/api/desktop/memory/ingest" && method === "POST") {
        const b = await readJson(request);
        if (!b || typeof b.appName !== "string" || typeof b.summary !== "string") return fail(400, "invalid_request");
        const res = await deps.memory.ingestEvent({
          appName: b.appName,
          windowTitle: typeof b.windowTitle === "string" ? b.windowTitle : "",
          summary: b.summary,
          entities: Array.isArray(b.entities) ? b.entities.filter((e): e is string => typeof e === "string") : undefined,
          idle: typeof b.idle === "boolean" ? b.idle : undefined,
          locked: typeof b.locked === "boolean" ? b.locked : undefined,
          privateWindow: typeof b.privateWindow === "boolean" ? b.privateWindow : undefined,
          timestamp: typeof b.timestamp === "string" ? b.timestamp : undefined,
        });
        if (res.admitted && res.observation) {
          deps.search.upsert({
            id: res.observation.id,
            source: "memory",
            title: `${res.observation.appName}: ${res.observation.windowTitle}`.trim(),
            body: res.observation.summary,
            updatedAt: res.observation.timestamp,
          });
        }
        return json({ ok: true, ...res, memory: await deps.memory.getState() }, res.admitted ? 201 : 200);
      }

      if (path === "/api/desktop/memory/merge/propose" && method === "POST") {
        const b = await readJson(request);
        if (!b || typeof b.sourceEntityId !== "string" || typeof b.targetEntityId !== "string") {
          return fail(400, "invalid_request");
        }
        try {
          const proposal = await deps.memory.proposeEntityMerge(
            b.sourceEntityId,
            b.targetEntityId,
            typeof b.reason === "string" ? b.reason : "",
          );
          return json({ ok: true, proposal, memory: await deps.memory.getState() }, 201);
        } catch (err: unknown) {
          return fail(422, err instanceof Error ? err.message : "merge_error");
        }
      }

      const mergeAct = path.match(/^\/api\/desktop\/memory\/merge\/([^/]+)\/(accept|undo)$/);
      if (mergeAct && method === "POST") {
        const id = decodeURIComponent(mergeAct[1]!);
        const rec = mergeAct[2] === "accept"
          ? await deps.memory.acceptEntityMerge(id)
          : await deps.memory.undoEntityMerge(id);
        if (!rec) return fail(404, "not_found");
        return json({ ok: true, record: rec, memory: await deps.memory.getState() });
      }

      if (path === "/api/desktop/memory/reflect" && method === "POST") {
        const proposals = await deps.memory.runReflect();
        return json({ ok: true, proposals, memory: await deps.memory.getState() });
      }

      if (path === "/api/desktop/scribe/check" && method === "POST") {
        const b = await readJson(request);
        if (!b || typeof b.text !== "string") return fail(400, "invalid_request");
        const muted = Array.isArray(b.mutedRules) ? b.mutedRules.filter((r): r is string => typeof r === "string") : [];
        return json({ ok: true, ...deps.scribe.check(b.text, muted) });
      }

      if (path === "/api/desktop/scribe/transform" && method === "POST") {
        const b = await readJson(request);
        const mode = b?.mode;
        if (
          !b ||
          typeof b.text !== "string" ||
          (mode !== "shorten" && mode !== "formal" && mode !== "casual" && mode !== "translate")
        ) {
          return fail(400, "invalid_request");
        }
        const res = await deps.scribe.transform(b.text, mode, typeof b.targetLang === "string" ? b.targetLang : undefined);
        if (!res.ok) return fail(503, res.code);
        return json(res);
      }

      if (path === "/api/desktop/clipboard" && method === "POST") {
        const b = await readJson(request);
        if (!b || typeof b.text !== "string") return fail(400, "invalid_request");
        const res = await deps.clipboard.copy(b.text, typeof b.sourceApp === "string" ? b.sourceApp : "unknown");
        return json({ ok: true, ...res, clipboard: await deps.clipboard.getState() }, res.stored ? 201 : 200);
      }

      const clipDel = path.match(/^\/api\/desktop\/clipboard\/([^/]+)$/);
      if (clipDel && method === "DELETE") {
        const deleted = await deps.clipboard.delete(decodeURIComponent(clipDel[1]!));
        if (!deleted) return fail(404, "not_found");
        return json({ ok: true, deleted: true, clipboard: await deps.clipboard.getState() });
      }

      if (path === "/api/desktop/search" && method === "GET") {
        const q = url.searchParams.get("q") ?? "";
        return json({ ok: true, results: deps.search.search(q) });
      }

      return fail(404, "not_found");
    }

    // ── Caesar Voice (B-005, B-006, B-026) ─────────────────────────────────
    if (isVoice) {
      if (deps.modules.get("caesar-voice")?.status !== "enabled") {
        return fail(503, "module_disabled");
      }
      if (path === "/api/voice" && method === "GET") {
        return json({ ok: true, status: deps.voice.status(), library: await deps.voice.library() });
      }
      if (path === "/api/voice/settings" && method === "POST") {
        const b = await readJson(request);
        if (!b) return fail(400, "invalid_request");
        const parsed = parseVoiceSettings(b);
        if (!parsed.ok) return fail(422, `invalid_settings:${parsed.errors.join(",")}`);
        deps.voice.updateSettings(parsed.settings);
        return json({ ok: true, settings: parsed.settings, status: deps.voice.status() });
      }
      if (path === "/api/voice/dictation/start" && method === "POST") {
        const res = deps.voice.start("click");
        if (!res.ok) return fail(res.reason === "recognizer_not_connected" ? 503 : 422, res.reason);
        return json({ ok: true, status: deps.voice.status() });
      }
      if (path === "/api/voice/dictation/stop" && method === "POST") {
        const res = await deps.voice.stop();
        if (!res.ok) return fail(res.reason === "recognizer_not_connected" ? 503 : 422, res.reason);
        return json({ ok: true, result: res, status: deps.voice.status(), library: await deps.voice.library() });
      }
      if (path === "/api/voice/dictation/cancel" && method === "POST") {
        deps.voice.cancel();
        return json({ ok: true, status: deps.voice.status() });
      }
      const libDel = path.match(/^\/api\/voice\/library\/([^/]+)$/);
      if (libDel && method === "DELETE") {
        const removed = await deps.voice.remove(decodeURIComponent(libDel[1]!));
        if (!removed) return fail(404, "not_found");
        return json({ ok: true, removed: true, library: await deps.voice.library() });
      }
      return fail(404, "not_found");
    }

    // ── Caesar Media (B-019) ───────────────────────────────────────────────
    if (isMedia) {
      if (deps.modules.get("caesar-media")?.status !== "enabled") {
        return fail(503, "module_disabled");
      }
      if (path === "/api/media" && method === "GET") {
        return json({ ok: true, status: deps.media.status(), queue: deps.media.view() });
      }
      if (path === "/api/media/preview" && method === "POST") {
        const b = await readJson(request);
        if (!b) return fail(400, "invalid_request");
        const planned = planStory({ title: b.title, script: b.script, character: b.character });
        if (!planned.ok) return fail(422, planned.error);
        return json({ ok: true, plan: planned.plan, preview: previewStory(planned.plan) });
      }
      if (path === "/api/media/enqueue" && method === "POST") {
        const b = await readJson(request);
        if (!b || !b.plan || typeof b.previewHash !== "string") return fail(400, "invalid_request");
        const res = await deps.media.enqueue(b.plan as StoryPlan, b.previewHash);
        if (!res.ok) return fail(422, res.error);
        return json({ ok: true, id: res.id, queue: deps.media.view() }, 201);
      }
      if (path === "/api/media/run" && method === "POST") {
        const res = await deps.media.runNext();
        if (!res.ran) {
          const code = res.reason === "not_connected" || res.reason === "verifier_not_connected" ? 503 : 422;
          return json({ ok: false, error: res.reason, queue: deps.media.view() }, code);
        }
        return json({ ok: true, job: res.job, queue: deps.media.view() });
      }
      const cancelJob = path.match(/^\/api\/media\/jobs\/([^/]+)\/cancel$/);
      if (cancelJob && method === "POST") {
        const ok = await deps.media.cancel(decodeURIComponent(cancelJob[1]!));
        if (!ok) return fail(404, "not_found");
        return json({ ok: true, cancelled: true, queue: deps.media.view() });
      }
      return fail(404, "not_found");
    }

    // ── Caesar Integrations (B-018) ────────────────────────────────────────
    if (isIntegrations) {
      if (deps.modules.get("caesar-integrations")?.status !== "enabled") {
        return fail(503, "module_disabled");
      }
      if (path === "/api/integrations" && method === "GET") {
        return json({
          ok: true,
          connections: await deps.integrations.connections(),
          pendingConfirmations: deps.integrations.pendingConfirmations(),
        });
      }
      const provAct = path.match(/^\/api\/integrations\/(google|microsoft)\/(connect|disconnect|mail|calendar|prepare-send)$/);
      if (provAct) {
        const provider = provAct[1] as ProviderId;
        const op = provAct[2]!;
        if (op === "mail" && method === "GET") {
          const res = await deps.integrations.readMail(provider);
          if (!res.ok) return fail(res.error === "not_connected" ? 503 : 502, res.error ?? "provider_unavailable");
          return json(res);
        }
        if (op === "calendar" && method === "GET") {
          const res = await deps.integrations.readCalendar(provider);
          if (!res.ok) return fail(res.error === "not_connected" ? 503 : 502, res.error ?? "provider_unavailable");
          return json(res);
        }
        if (op === "connect" && method === "POST") {
          const b = await readJson(request);
          if (!b || typeof b.token !== "string") return fail(400, "invalid_request");
          const res = await deps.integrations.connect(provider, b.token);
          if (!res.ok) return fail(422, res.error ?? "invalid_connection");
          return json({ ok: true, connection: res.connection, connections: await deps.integrations.connections() });
        }
        if (op === "disconnect" && method === "POST") {
          await deps.integrations.disconnect(provider);
          return json({ ok: true, connections: await deps.integrations.connections() });
        }
        if (op === "prepare-send" && method === "POST") {
          const b = await readJson(request);
          if (!b || typeof b.to !== "string" || typeof b.subject !== "string" || typeof b.body !== "string") {
            return fail(400, "invalid_request");
          }
          const res = await deps.integrations.prepareSend(provider, { to: b.to, subject: b.subject, body: b.body });
          if (!res.ok) return fail(res.error === "not_connected" ? 503 : 422, res.error ?? "invalid_draft");
          return json({ ok: true, confirmation: res.confirmation, pendingConfirmations: deps.integrations.pendingConfirmations() }, 201);
        }
      }
      const confMatch = path.match(/^\/api\/integrations\/confirm\/([^/]+)$/);
      if (confMatch && method === "POST") {
        const res = await deps.integrations.confirmSend(decodeURIComponent(confMatch[1]!));
        if (!res.ok) return fail(res.error === "confirmation_not_found" ? 404 : 502, res.error ?? "send_failed");
        return json({ ok: true, sent: true, pendingConfirmations: deps.integrations.pendingConfirmations() });
      }
      if (confMatch && method === "DELETE") {
        const cancelled = await deps.integrations.cancelSend(decodeURIComponent(confMatch[1]!));
        if (!cancelled) return fail(404, "not_found");
        return json({ ok: true, cancelled: true, pendingConfirmations: deps.integrations.pendingConfirmations() });
      }
      return fail(404, "not_found");
    }

    // ── Caesar Engines (Local Engines, B-022 License, B-029 Audit, B-156) ──
    if (deps.modules.get("caesar-engines")?.status !== "enabled") {
      return fail(503, "module_disabled");
    }

    if (path === "/api/engines" && method === "GET") {
      return json({
        ok: true,
        engines: deps.engines.status(),
        license: deps.licenses.evaluateCompliance(),
        privacyGate: evaluatePrivacyAdGate({}),
        activity: await deps.activityLog.query(),
      });
    }

    const loadMatch = path.match(/^\/api\/engines\/models\/([^/]+)\/load$/);
    if (loadMatch && method === "POST") {
      const res = await deps.engines.loadModel(decodeURIComponent(loadMatch[1]!));
      if (!res.ok) return fail(res.state === "not_connected" ? 503 : 422, res.error ?? "load_failed");
      return json({ ok: true, state: res.state, engines: deps.engines.status() });
    }

    if (path === "/api/engines/activity" && method === "GET") {
      const records = await deps.activityLog.query({
        agentId: url.searchParams.get("agentId") ?? undefined,
        targetNote: url.searchParams.get("targetNote") ?? undefined,
        approvalId: url.searchParams.get("approvalId") ?? undefined,
      });
      return json({ ok: true, records });
    }

    if (path === "/api/engines/activity" && method === "POST") {
      const b = await readJson(request);
      if (!b || typeof b.agentId !== "string" || typeof b.action !== "string" || typeof b.summary !== "string") {
        return fail(400, "invalid_request");
      }
      const record = await deps.activityLog.record({
        agentId: b.agentId,
        action: b.action,
        provenance: typeof b.provenance === "string" ? b.provenance : "local",
        summary: b.summary,
        targetNote: typeof b.targetNote === "string" ? b.targetNote : undefined,
        approvalId: typeof b.approvalId === "string" ? b.approvalId : undefined,
      });
      return json({ ok: true, record }, 201);
    }

    if (path === "/api/engines/privacy-check" && method === "POST") {
      const b = (await readJson(request)) ?? {};
      const urls = Array.isArray(b.urls) ? b.urls.filter((u): u is string => typeof u === "string") : [];
      const payloads = Array.isArray(b.payloads) ? b.payloads.filter((p): p is string => typeof p === "string") : [];
      return json({ ok: true, gate: evaluatePrivacyAdGate({ urls, payloads }) });
    }

    return fail(404, "not_found");
  };
}
