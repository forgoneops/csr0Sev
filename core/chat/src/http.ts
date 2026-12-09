import {
  CONNECTOR_PRESETS,
  validateCustomConnectorConfig,
  type AttachmentInput,
  type ConnectorId,
  type CrewRoom,
  type CustomConnectorConfig,
  type EffortLevel,
  type RoutingCategory,
  type RoutingPolicy,
} from "../../connectors/src/index.ts";
import type { CallerRole } from "./approvals.ts";
import type { ChatRuntime } from "./runtime.ts";
import type { ApprovalDecisionAction, ApprovalScope, ChatStreamEvent } from "./types.ts";

const MAX_BODY_BYTES = 256 * 1024;

export interface ChatApiHandlerOptions {
  authorize?: (request: Request) => boolean;
}

function jsonError(status: number, error: string, extra?: Record<string, unknown>): Response {
  return Response.json({ ok: false, error, ...extra }, { status });
}

function safeDecode(raw: string): { ok: true; value: string } | { ok: false; response: Response } {
  try {
    return { ok: true, value: decodeURIComponent(raw) };
  } catch {
    return { ok: false, response: jsonError(400, "invalid_encoding") };
  }
}

function getCallerRole(request: Request, options?: ChatApiHandlerOptions): CallerRole {
  if (request.headers.get("x-caesar-agent")?.trim()) return "agent";
  const roleHeader = request.headers.get("x-caesar-role")?.trim().toLowerCase();
  if (roleHeader && roleHeader !== "owner") return "agent";
  const auth = request.headers.get("authorization")?.trim().toLowerCase() ?? "";
  if (auth.startsWith("bearer agent-") || auth.startsWith("agent ")) return "agent";
  if (options?.authorize && !options.authorize(request)) return "agent";
  return "owner";
}

async function readJsonBody(request: Request): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const ct = request.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|\s*$)/i.test(ct)) {
    return { ok: false, response: jsonError(400, "invalid_content_type") };
  }
  const len = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
    return { ok: false, response: jsonError(413, "too_large") };
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, response: jsonError(400, "invalid_request") };
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return { ok: false, response: jsonError(413, "too_large") };
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, response: jsonError(400, "invalid_request") };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, response: jsonError(400, "invalid_json") };
  }
}

function formatSse(event: ChatStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function createSessionSseResponse(runtime: ChatRuntime, sessionId: string, closeOnTurnEndFor?: string): Response {
  const session = runtime.getSession(sessionId);
  if (!session) return jsonError(404, "not_found");

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (ev: ChatStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(formatSse(ev)));
          if (closeOnTurnEndFor && ev.type === "turn_end" && ev.turnId === closeOnTurnEndFor) {
            closed = true;
            unsubscribe?.();
            unsubscribe = null;
            controller.close();
          }
        } catch {
          closed = true;
          unsubscribe?.();
          unsubscribe = null;
        }
      };

      // Bun closes connections idle for 10s; long silent turns (thinking, tools) need a keepalive comment.
      const ping = setInterval(() => {
        if (closed) return clearInterval(ping);
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          clearInterval(ping);
          closed = true;
          unsubscribe?.();
          unsubscribe = null;
        }
      }, 8_000);

      // Subscribe BEFORE sending initial snapshot so no live delta is missed
      unsubscribe = runtime.subscribe(sessionId, send);
      send({ type: "snapshot", session });

      if (closeOnTurnEndFor) {
        const latest = runtime.getSession(sessionId);
        if (!latest || latest.activeTurnId !== closeOnTurnEndFor) {
          closed = true;
          unsubscribe?.();
          unsubscribe = null;
          try {
            controller.close();
          } catch {}
        }
      }
    },
    cancel() {
      // A-010: client disconnect ONLY detaches the listener; server turn continues!
      closed = true;
      unsubscribe?.();
      unsubscribe = null;
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
    },
  });
}

export function createChatApiHandler(
  runtime: ChatRuntime,
  options?: ChatApiHandlerOptions,
): (request: Request) => Promise<Response | null> {
  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // ── Connectors & Routing ───────────────────────────────────────────────
    if (path === "/api/connectors" && method === "GET") {
      const probe = url.searchParams.get("probe") === "1";
      if (probe && getCallerRole(request, options) !== "owner") {
        return jsonError(403, "owner_only");
      }
      const connectors = await runtime.connectors.snapshot({ probe });
      const routing = await runtime.connectors.routing.getPolicy();
      return Response.json({
        ok: true,
        connectors,
        routing,
        primaryConnectorId: runtime.connectors.getPrimaryConnectorId(),
      });
    }

    if (path === "/api/connectors/presets" && method === "GET") {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "owner_only");
      return Response.json({ ok: true, presets: CONNECTOR_PRESETS });
    }

    if (path === "/api/connectors/primary" && method === "GET") {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "owner_only");
      return Response.json({ ok: true, primaryConnectorId: runtime.connectors.getPrimaryConnectorId() });
    }

    if (path === "/api/connectors/primary" && method === "PUT") {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "owner_only");
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const connectorId = typeof parsed.body.connectorId === "string" ? parsed.body.connectorId.trim() : "";
      if (!connectorId) return jsonError(400, "invalid_request", { cause: "connectorId is required." });
      const res = await runtime.connectors.setPrimaryConnector(connectorId as ConnectorId);
      if (!res.ok) {
        const status = res.code === "connector_not_found" ? 404 : 422;
        return jsonError(status, res.code, { cause: res.cause });
      }
      return Response.json({ ok: true, primaryConnectorId: res.primaryConnectorId });
    }

    if (path === "/api/connectors/custom" && method === "POST") {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "owner_only");
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const validated = validateCustomConnectorConfig(parsed.body);
      if (!validated.ok) return jsonError(400, validated.code, { cause: validated.cause });
      try {
        await runtime.connectors.addCustomConnector(validated.config);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.startsWith("reserved_connector_id:")) {
          return jsonError(409, "reserved_connector_id", {
            cause: message.replace(/^reserved_connector_id:\s*/, ""),
          });
        }
        return jsonError(400, "invalid_config", { cause: message });
      }
      const config = runtime.connectors.getCustomConfig(validated.config.id);
      const adapter = runtime.connectors.get(validated.config.id);
      const models = adapter ? await adapter.models().catch(() => []) : [];
      const connector = adapter
        ? {
            id: adapter.id,
            label: adapter.label,
            protocol: adapter.protocol,
            scope: adapter.scope,
            capabilities: adapter.capabilities,
            crew: adapter.crew,
            ...(adapter.egress ? { egress: adapter.egress } : {}),
            models,
            enabled: runtime.connectors.isEnabled(adapter.id),
            custom: runtime.connectors.isCustom(adapter.id),
            primary: runtime.connectors.getPrimaryConnectorId() === adapter.id,
          }
        : null;
      return Response.json({ ok: true, config, connector }, { status: 201 });
    }

    const customMatch = path.match(/^\/api\/connectors\/custom\/([^/]+)$/);
    if (customMatch && (method === "PATCH" || method === "DELETE")) {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "owner_only");
      const decodedId = safeDecode(customMatch[1]!);
      if (!decodedId.ok) return decodedId.response;
      const id = decodedId.value as ConnectorId;
      if (method === "PATCH") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return parsed.response;
        const patch = parsed.body as Partial<Omit<CustomConnectorConfig, "id">>;
        try {
          const updated = await runtime.connectors.updateCustomConnector(id, patch);
          if (!updated) return jsonError(404, "connector_not_found");
        } catch (err: unknown) {
          return jsonError(400, "invalid_config", { cause: err instanceof Error ? err.message : String(err) });
        }
        const config = runtime.connectors.getCustomConfig(id);
        const adapter = runtime.connectors.get(id);
        const models = adapter ? await adapter.models().catch(() => []) : [];
        const connector = adapter
          ? {
              id: adapter.id,
              label: adapter.label,
              protocol: adapter.protocol,
              scope: adapter.scope,
              capabilities: adapter.capabilities,
              crew: adapter.crew,
              ...(adapter.egress ? { egress: adapter.egress } : {}),
              models,
              enabled: runtime.connectors.isEnabled(adapter.id),
              custom: runtime.connectors.isCustom(adapter.id),
              primary: runtime.connectors.getPrimaryConnectorId() === adapter.id,
            }
          : null;
        return Response.json({ ok: true, config, connector });
      }
      if (method === "DELETE") {
        const removed = await runtime.connectors.removeCustomConnector(id);
        if (!removed) return jsonError(404, "connector_not_found");
        return Response.json({
          ok: true,
          id,
          primaryConnectorId: runtime.connectors.getPrimaryConnectorId(),
        });
      }
    }

    const enabledMatch = path.match(/^\/api\/connectors\/([^/]+)\/enabled$/);
    if (enabledMatch && method === "PUT") {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "owner_only");
      const decodedId = safeDecode(enabledMatch[1]!);
      if (!decodedId.ok) return decodedId.response;
      const id = decodedId.value as ConnectorId;
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      if (typeof parsed.body.enabled !== "boolean") {
        return jsonError(400, "invalid_request", { cause: "enabled must be a boolean." });
      }
      const ok = await runtime.connectors.setEnabled(id, parsed.body.enabled);
      if (!ok) return jsonError(404, "connector_not_found");
      return Response.json({
        ok: true,
        id,
        enabled: parsed.body.enabled,
        primaryConnectorId: runtime.connectors.getPrimaryConnectorId(),
      });
    }

    const probeMatch = path.match(/^\/api\/connectors\/([^/]+)\/probe$/);
    if (probeMatch && method === "POST") {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "owner_only");
      const decodedId = safeDecode(probeMatch[1]!);
      if (!decodedId.ok) return decodedId.response;
      const id = decodedId.value as ConnectorId;
      const health = await runtime.connectors.probe(id);
      if (!health) return jsonError(404, "connector_not_found");
      return Response.json({ ok: true, health });
    }

    if (path === "/api/routing" && method === "GET") {
      const routing = await runtime.connectors.routing.getPolicy();
      return Response.json({ ok: true, routing });
    }

    if (path === "/api/routing" && method === "PUT") {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "owner_only");
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const body = parsed.body;
      if (body.category && typeof body.category === "object") {
        const cat = body.category as RoutingCategory;
        if (!cat.id || !Array.isArray(cat.chain)) return jsonError(400, "invalid_routing_category");
        const routing = await runtime.connectors.routing.upsertCategory(cat);
        return Response.json({ ok: true, routing });
      }
      if (body.categories && typeof body.categories === "object") {
        const routing = await runtime.connectors.routing.replacePolicy(body as unknown as RoutingPolicy);
        return Response.json({ ok: true, routing });
      }
      return jsonError(400, "invalid_request");
    }

    // ── Chat Sessions ──────────────────────────────────────────────────────
    if (path === "/api/chat/sessions" && method === "GET") {
      return Response.json({
        ok: true,
        sessions: runtime.listSessions(),
        recovery: runtime.store.getRecoveryEntries(),
      });
    }

    if (path === "/api/chat/sessions" && method === "POST") {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const b = parsed.body;
      const res = await runtime.createSession({
        title: typeof b.title === "string" ? b.title : undefined,
        connectorId: typeof b.connectorId === "string" ? (b.connectorId as ConnectorId) : typeof b.engine === "string" ? (b.engine as ConnectorId) : undefined,
        modelId: typeof b.modelId === "string" ? b.modelId : typeof b.model === "string" ? b.model : undefined,
        effort: typeof b.effort === "string" ? (b.effort as EffortLevel) : undefined,
        room: typeof b.room === "string" ? (b.room as CrewRoom) : undefined,
        maxTokens: typeof b.maxTokens === "number" ? b.maxTokens : undefined,
      });
      if (!res.ok) return jsonError(res.status, res.code, { cause: res.cause });
      return Response.json({ ok: true, session: res.session, id: res.session.id }, { status: 201 });
    }

    const sessionMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)$/);
    if (sessionMatch) {
      const decodedSessionId = safeDecode(sessionMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const sessionId = decodedSessionId.value;
      if (method === "GET") {
        const session = runtime.getSession(sessionId);
        if (!session) return jsonError(404, "not_found");
        return Response.json({ ok: true, session, messages: session.messages });
      }
      if (method === "PATCH") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return parsed.response;
        const b = parsed.body;
        const res = await runtime.updateSession(sessionId, {
          title: typeof b.title === "string" ? b.title : undefined,
          connectorId: typeof b.connectorId === "string" ? (b.connectorId as ConnectorId) : undefined,
          modelId: typeof b.modelId === "string" ? b.modelId : undefined,
          effort: typeof b.effort === "string" ? (b.effort as EffortLevel) : undefined,
          room: typeof b.room === "string" ? (b.room as CrewRoom) : undefined,
        });
        if (!res.ok) return jsonError(res.status, res.code, { cause: res.cause });
        return Response.json({ ok: true, session: res.session });
      }
      if (method === "DELETE") {
        const res = await runtime.deleteSession(sessionId);
        if (!res.ok) return jsonError(res.status, res.code);
        return Response.json({ ok: true });
      }
    }

    const streamMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/stream$/);
    if (streamMatch && method === "GET") {
      const decodedSessionId = safeDecode(streamMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const sessionId = decodedSessionId.value;
      return createSessionSseResponse(runtime, sessionId);
    }

    const turnsMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/turns$/);
    if (turnsMatch && method === "POST") {
      const decodedSessionId = safeDecode(turnsMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const sessionId = decodedSessionId.value;
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const b = parsed.body;
      const content = typeof b.content === "string" ? b.content : "";
      const attachments = Array.isArray(b.attachments) ? (b.attachments as AttachmentInput[]) : undefined;
      const category = typeof b.category === "string" ? b.category : undefined;

      const res = await runtime.submitTurn(sessionId, { content, attachments, category });
      if (!res.ok) {
        return jsonError(res.status, res.code, {
          cause: res.error.cause,
          fix: res.error.fix,
          action: res.error.action,
          detail: res.error,
        });
      }

      const wantsSse = (request.headers.get("accept") ?? "").includes("text/event-stream");
      if (!res.queued && wantsSse) {
        return createSessionSseResponse(runtime, sessionId, res.turnId);
      }

      if (res.queued) {
        return Response.json({ ok: true, queued: true, queuedItem: res.queuedItem, queue: res.queue }, { status: 202 });
      }
      return Response.json({
        ok: true,
        queued: false,
        turnId: res.turnId,
        userMessage: res.userMessage,
        assistantMessage: res.assistantMessage,
        route: res.route,
      });
    }

    const stopMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/stop$/);
    if (stopMatch && method === "POST") {
      const decodedSessionId = safeDecode(stopMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const sessionId = decodedSessionId.value;
      const session = runtime.getSession(sessionId);
      if (!session) return jsonError(404, "not_found");
      const stopped = runtime.stopTurn(sessionId);
      return Response.json({ ok: true, stopped });
    }

    const queueItemMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/queue\/([^/]+)$/);
    if (queueItemMatch) {
      const decodedSessionId = safeDecode(queueItemMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const decodedItemId = safeDecode(queueItemMatch[2]!);
      if (!decodedItemId.ok) return decodedItemId.response;
      const sessionId = decodedSessionId.value;
      const itemId = decodedItemId.value;
      if (method === "PATCH") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return parsed.response;
        const content = typeof parsed.body.content === "string" ? parsed.body.content : "";
        const res = await runtime.updateQueuedPrompt(sessionId, itemId, content);
        if (!res.ok) return jsonError(res.status, res.code);
        return Response.json({ ok: true, item: res.item, queue: res.queue });
      }
      if (method === "DELETE") {
        const res = await runtime.removeQueuedPrompt(sessionId, itemId);
        if (!res.ok) return jsonError(res.status, res.code);
        return Response.json({ ok: true, queue: res.queue });
      }
    }

    const editMsgMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/messages\/([^/]+)$/);
    if (editMsgMatch && method === "PATCH") {
      const decodedSessionId = safeDecode(editMsgMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const decodedMessageId = safeDecode(editMsgMatch[2]!);
      if (!decodedMessageId.ok) return decodedMessageId.response;
      const sessionId = decodedSessionId.value;
      const messageId = decodedMessageId.value;
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const content = typeof parsed.body.content === "string" ? parsed.body.content : "";
      const rerun = parsed.body.rerun !== false;
      const res = await runtime.editMessage(sessionId, messageId, content, rerun);
      if (!res.ok) return jsonError(res.status, res.code);
      return Response.json({ ok: true, session: res.session, ...(res.turnId ? { turnId: res.turnId } : {}) });
    }

    const regenMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/regenerate$/);
    if (regenMatch && method === "POST") {
      const decodedSessionId = safeDecode(regenMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const sessionId = decodedSessionId.value;
      let messageId: string | undefined;
      if ((request.headers.get("content-type") ?? "").includes("application/json")) {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return parsed.response;
        if (typeof parsed.body.messageId === "string") messageId = parsed.body.messageId;
      }
      const res = await runtime.regenerate(sessionId, messageId);
      if (!res.ok) return jsonError(res.status, res.code);
      return Response.json({ ok: true, session: res.session, turnId: res.turnId });
    }

    const continueMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/continue$/);
    if (continueMatch && method === "POST") {
      const decodedSessionId = safeDecode(continueMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const sessionId = decodedSessionId.value;
      const res = await runtime.continueTurn(sessionId);
      if (!res.ok) return jsonError(res.status, res.code);
      return Response.json({ ok: true, session: res.session, turnId: res.turnId });
    }

    const forkMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/fork$/);
    if (forkMatch && method === "POST") {
      const decodedSessionId = safeDecode(forkMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const sessionId = decodedSessionId.value;
      let upToMessageId: string | undefined;
      if ((request.headers.get("content-type") ?? "").includes("application/json")) {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return parsed.response;
        if (typeof parsed.body.messageId === "string") upToMessageId = parsed.body.messageId;
      }
      const res = await runtime.forkSession(sessionId, upToMessageId);
      if (!res.ok) return jsonError(res.status, res.code);
      return Response.json({ ok: true, session: res.session }, { status: 201 });
    }

    const budgetMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/budget$/);
    if (budgetMatch && method === "POST") {
      const decodedSessionId = safeDecode(budgetMatch[1]!);
      if (!decodedSessionId.ok) return decodedSessionId.response;
      const sessionId = decodedSessionId.value;
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const action = parsed.body.action;
      if (action !== "keep_going" && action !== "compact" && action !== "new_session") {
        return jsonError(400, "invalid_budget_action");
      }
      const res = await runtime.applyBudgetAction(sessionId, action);
      if (!res.ok) return jsonError(res.status, res.code);
      return Response.json({ ok: true, session: res.session });
    }

    // ── Approvals Inbox & Rules (A-040, A-041) ─────────────────────────────
    if (path === "/api/approvals" && method === "GET") {
      const status = url.searchParams.get("status") ?? undefined;
      return Response.json({
        ok: true,
        approvals: runtime.approvals.listApprovals(status as never),
        rules: runtime.approvals.listRules(),
        lockedTools: runtime.approvals.listLockedTools(),
      });
    }

    if (path === "/api/approvals" && method === "POST") {
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const b = parsed.body;
      if (typeof b.sessionId !== "string" || typeof b.toolName !== "string" || typeof b.actionSummary !== "string") {
        return jsonError(400, "invalid_request");
      }
      const res = await runtime.approvals.submit({
        sessionId: b.sessionId,
        turnId: typeof b.turnId === "string" ? b.turnId : "manual",
        connectorId: (typeof b.connectorId === "string"
          ? b.connectorId
          : runtime.connectors.getPrimaryConnectorId() ?? "default") as ConnectorId,
        toolName: b.toolName,
        actionSummary: b.actionSummary,
        payload: b.payload && typeof b.payload === "object" && !Array.isArray(b.payload) ? (b.payload as Record<string, unknown>) : {},
      });
      if (!res.ok) return jsonError(403, res.code, { cause: res.reason });
      return Response.json({ ok: true, approval: res.item, autoApproved: res.autoApproved }, { status: 201 });
    }

    const decideMatch = path.match(/^\/api\/approvals\/([^/]+)\/decide$/);
    if (decideMatch && method === "POST") {
      const decodedId = safeDecode(decideMatch[1]!);
      if (!decodedId.ok) return decodedId.response;
      const id = decodedId.value;
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const b = parsed.body;
      const action = b.action as ApprovalDecisionAction;
      if (!["approve", "edit", "send_back", "reject"].includes(action)) {
        return jsonError(400, "invalid_approval_action");
      }
      const scope: ApprovalScope | undefined = b.scope === "always" ? "always" : b.scope === "once" ? "once" : undefined;
      const res = await runtime.approvals.decide({
        id,
        callerRole: getCallerRole(request, options),
        action,
        scope,
        editedPayload:
          b.editedPayload && typeof b.editedPayload === "object" && !Array.isArray(b.editedPayload)
            ? (b.editedPayload as Record<string, unknown>)
            : undefined,
        note: typeof b.note === "string" ? b.note : undefined,
      });
      if (!res.ok) return jsonError(res.status, res.code, { cause: res.reason });
      return Response.json({ ok: true, approval: res.item, ...(res.rule ? { rule: res.rule } : {}) });
    }

    if (path === "/api/approvals/rules" && method === "GET") {
      return Response.json({ ok: true, rules: runtime.approvals.listRules() });
    }

    const ruleMatch = path.match(/^\/api\/approvals\/rules\/([^/]+)$/);
    if (ruleMatch && method === "DELETE") {
      const decodedRuleId = safeDecode(ruleMatch[1]!);
      if (!decodedRuleId.ok) return decodedRuleId.response;
      const ruleId = decodedRuleId.value;
      const res = await runtime.approvals.revokeRule(ruleId, getCallerRole(request, options));
      if (!res.ok) return jsonError(res.status, res.code);
      return Response.json({ ok: true });
    }

    if (path === "/api/approvals/locked-tools" && method === "PUT") {
      if (getCallerRole(request, options) !== "owner") return jsonError(403, "agent_cannot_decide");
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      if (!Array.isArray(parsed.body.tools)) return jsonError(400, "invalid_request");
      const lockedTools = await runtime.approvals.setLockedTools(parsed.body.tools.map(String));
      return Response.json({ ok: true, lockedTools });
    }

    return null;
  };
}
