import { randomUUID } from "node:crypto";
import {
  EgressDeniedError,
  runWithEgressPolicy,
  type EgressPolicyStore,
} from "../../egress/src/index.ts";
import type {
  AttachmentInput,
  ConnectorEvent,
  ConnectorId,
  ConnectorRegistry,
  CrewRoom,
  EffortLevel,
  RouteRecord,
  StructuredConnectorError,
} from "../../connectors/src/index.ts";
import { ApprovalInbox, evaluateToolGuard } from "./approvals.ts";
import { ChatStore } from "./store.ts";
import type {
  ChatMessage,
  ChatSession,
  ChatStreamEvent,
  QueuedPrompt,
  ToolCallRecord,
} from "./types.ts";

export interface ChatRuntimeOptions {
  store: ChatStore;
  connectors: ConnectorRegistry;
  approvals?: ApprovalInbox;
  egressPolicy?: EgressPolicyStore;
  defaultMaxTokens?: number;
  clock?: () => Date;
}

type StreamListener = (event: ChatStreamEvent) => void;

interface ActiveRun {
  turnId: string;
  controller: AbortController;
  done: Promise<void>;
}

const DEFAULT_MAX_TOKENS = 8000;

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export class ChatRuntime {
  readonly store: ChatStore;
  readonly connectors: ConnectorRegistry;
  readonly approvals: ApprovalInbox;
  readonly egressPolicy?: EgressPolicyStore;
  private readonly clock: () => Date;
  private readonly defaultMaxTokens: number;
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly listeners = new Map<string, Set<StreamListener>>();

  constructor(options: ChatRuntimeOptions) {
    this.store = options.store;
    this.connectors = options.connectors;
    this.egressPolicy = options.egressPolicy ?? options.connectors.egressPolicy;
    this.clock = options.clock ?? (() => new Date());
    this.defaultMaxTokens = options.defaultMaxTokens ?? DEFAULT_MAX_TOKENS;
    this.approvals =
      options.approvals ??
      new ApprovalInbox({
        store: this.store,
        clock: this.clock,
        onDecision: (approval) => {
          this.emit(approval.sessionId, {
            type: "approval_decided",
            sessionId: approval.sessionId,
            approval: structuredClone(approval),
          });
        },
      });
  }

  async init(): Promise<void> {
    await this.store.load();
    await this.connectors.loadConfig();
    await this.connectors.routing.load();
  }

  private emit(sessionId: string, event: ChatStreamEvent): void {
    const subs = this.listeners.get(sessionId);
    if (!subs) return;
    for (const fn of subs) {
      try {
        fn(event);
      } catch {}
    }
  }

  subscribe(sessionId: string, listener: StreamListener): () => void {
    let subs = this.listeners.get(sessionId);
    if (!subs) {
      subs = new Set();
      this.listeners.set(sessionId, subs);
    }
    subs.add(listener);
    return () => {
      subs?.delete(listener);
      if (subs && subs.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  listSessions(): ChatSession[] {
    return this.store.getState().sessions.map((s) => structuredClone(s));
  }

  getSession(id: string): ChatSession | null {
    const found = this.store.getState().sessions.find((s) => s.id === id);
    return found ? structuredClone(found) : null;
  }

  private findSessionRef(id: string): ChatSession | undefined {
    return this.store.getState().sessions.find((s) => s.id === id);
  }

  async createSession(input: {
    title?: string;
    connectorId?: ConnectorId;
    modelId?: string;
    effort?: EffortLevel;
    room?: CrewRoom;
    maxTokens?: number;
  } = {}): Promise<{ ok: true; session: ChatSession } | { ok: false; status: number; code: string; cause: string }> {
    const connectorId = input.connectorId ?? this.connectors.getPrimaryConnectorId();
    if (!connectorId) {
      return {
        ok: false,
        status: 503,
        code: "no_enabled_connector",
        cause: "No connector is currently enabled.",
      };
    }
    const adapter = this.connectors.get(connectorId);
    if (!adapter) {
      return {
        ok: false,
        status: 404,
        code: "connector_not_found",
        cause: `Connector '${connectorId}' is not registered.`,
      };
    }
    if (!this.connectors.isEnabled(connectorId)) {
      return {
        ok: false,
        status: 422,
        code: "connector_disabled",
        cause: `Connector '${connectorId}' is disabled.`,
      };
    }

    const models = await adapter.models();
    const chosenModel = input.modelId ?? models[0]?.id ?? `${connectorId}-default`;
    if (models.length > 0 && !models.some((m) => m.id === chosenModel)) {
      return {
        ok: false,
        status: 422,
        code: "model_not_available",
        cause: `Model '${chosenModel}' is not available on ${adapter.label}.`,
      };
    }

    const now = this.clock().toISOString();
    const session: ChatSession = {
      id: randomUUID(),
      title: input.title?.trim() || `${adapter.crew.name} chat`,
      connectorId,
      modelId: chosenModel,
      effort: input.effort ?? "medium",
      room: input.room ?? adapter.crew.defaultRoom,
      budget: {
        maxTokens: input.maxTokens && input.maxTokens > 0 ? Math.floor(input.maxTokens) : this.defaultMaxTokens,
        usedTokens: 0,
        status: "ok",
      },
      messages: [],
      queue: [],
      activeTurnId: null,
      createdAt: now,
      updatedAt: now,
    };

    this.store.getState().sessions.unshift(session);
    await this.store.save();
    return { ok: true, session: structuredClone(session) };
  }

  async updateSession(
    sessionId: string,
    patch: {
      title?: string;
      connectorId?: ConnectorId;
      modelId?: string;
      effort?: EffortLevel;
      room?: CrewRoom;
    },
  ): Promise<{ ok: true; session: ChatSession } | { ok: false; status: number; code: string; cause: string }> {
    const session = this.findSessionRef(sessionId);
    if (!session) {
      return { ok: false, status: 404, code: "not_found", cause: "Chat session not found." };
    }

    const nextConnectorId = patch.connectorId ?? session.connectorId;
    const adapter = this.connectors.get(nextConnectorId);
    if (!adapter) {
      return { ok: false, status: 404, code: "connector_not_found", cause: `Connector '${nextConnectorId}' not found.` };
    }
    if (patch.connectorId && !this.connectors.isEnabled(nextConnectorId)) {
      return { ok: false, status: 422, code: "connector_disabled", cause: `Connector '${nextConnectorId}' is disabled.` };
    }

    const models = await adapter.models();
    let nextModelId = patch.modelId ?? session.modelId;
    if (patch.connectorId && !patch.modelId && !models.some((m) => m.id === nextModelId)) {
      nextModelId = models[0]?.id ?? nextModelId;
    }
    if (models.length > 0 && !models.some((m) => m.id === nextModelId)) {
      return {
        ok: false,
        status: 422,
        code: "model_not_available",
        cause: `Model '${nextModelId}' is not offered by ${adapter.label}; dropped models are not sent.`,
      };
    }

    if (patch.title !== undefined) {
      const trimmed = patch.title.trim();
      if (trimmed) session.title = trimmed;
    }
    session.connectorId = nextConnectorId;
    session.modelId = nextModelId;
    if (patch.effort === "low" || patch.effort === "medium" || patch.effort === "high") {
      session.effort = patch.effort;
    }
    if (patch.room === "lair" || patch.room === "audience") {
      session.room = patch.room;
    }
    session.updatedAt = this.clock().toISOString();
    await this.store.save();
    return { ok: true, session: structuredClone(session) };
  }

  async deleteSession(sessionId: string): Promise<{ ok: true } | { ok: false; status: number; code: string }> {
    const sessions = this.store.getState().sessions;
    const idx = sessions.findIndex((s) => s.id === sessionId);
    if (idx === -1) return { ok: false, status: 404, code: "not_found" };
    this.stopTurn(sessionId);
    sessions.splice(idx, 1);
    await this.store.save();
    return { ok: true };
  }

  /**
   * Submit a prompt to a session (A-010, A-012, A-014, A-015, A-017).
   * - Validates attachments and model before sending.
   * - If a turn is already active on this session, enqueues the prompt on the
   *   server (persisted) and returns { queued: true, queuedItem }.
   * - Otherwise starts a server-side turn that survives client disconnect.
   */
  async submitTurn(
    sessionId: string,
    input: {
      content: string;
      attachments?: AttachmentInput[];
      category?: string;
    },
  ): Promise<
    | { ok: true; queued: false; turnId: string; userMessage: ChatMessage; assistantMessage: ChatMessage; route: RouteRecord }
    | { ok: true; queued: true; queuedItem: QueuedPrompt; queue: QueuedPrompt[] }
    | { ok: false; status: number; code: string; error: StructuredConnectorError }
  > {
    const session = this.findSessionRef(sessionId);
    if (!session) {
      return {
        ok: false,
        status: 404,
        code: "not_found",
        error: {
          code: "not_found",
          cause: "Chat session not found.",
          fix: "Create a new chat session.",
          action: "none",
          retryable: false,
        },
      };
    }

    const content = input.content.trim();
    if (!content && (!input.attachments || input.attachments.length === 0)) {
      return {
        ok: false,
        status: 400,
        code: "empty_prompt",
        error: {
          code: "empty_prompt",
          cause: "Message cannot be empty.",
          fix: "Enter a prompt or attach a supported file.",
          action: "none",
          retryable: false,
        },
      };
    }

    if (session.budget.status === "reached") {
      return {
        ok: false,
        status: 422,
        code: "budget_reached",
        error: {
          code: "budget_reached",
          cause: "Conversation token budget has been reached.",
          fix: "Choose Keep going, Compact, or New session.",
          action: "none",
          retryable: false,
        },
      };
    }

    const adapter = this.connectors.get(session.connectorId);
    if (!adapter) {
      return {
        ok: false,
        status: 404,
        code: "connector_not_found",
        error: {
          code: "connector_not_found",
          cause: `Connector '${session.connectorId}' is not registered.`,
          fix: "Switch to an installed connector.",
          action: "switch_model",
          retryable: false,
        },
      };
    }
    if (!this.connectors.isEnabled(session.connectorId)) {
      return {
        ok: false,
        status: 422,
        code: "connector_disabled",
        error: {
          code: "connector_disabled",
          cause: `Connector '${session.connectorId}' is disabled.`,
          fix: "Enable this connector or switch the session to an enabled connector.",
          action: "switch_model",
          retryable: false,
        },
      };
    }

    // A-015: verify model is still offered by connector before sending
    const models = await adapter.models();
    if (models.length > 0 && !models.some((m) => m.id === session.modelId)) {
      return {
        ok: false,
        status: 422,
        code: "model_not_available",
        error: {
          code: "model_not_available",
          cause: `Model '${session.modelId}' is no longer available on ${adapter.label}.`,
          fix: "Pick another model in the model picker before sending.",
          action: "switch_model",
          retryable: false,
        },
      };
    }

    // A-014: refuse unsupported attachments before sending
    const attCheck = this.connectors.validateAttachments(session.connectorId, input.attachments);
    if (!attCheck.ok) {
      return {
        ok: false,
        status: 422,
        code: attCheck.error.code,
        error: attCheck.error,
      };
    }

    // A-012: If a turn is already active on this session, enqueue on the server
    if (this.activeRuns.has(sessionId)) {
      const now = this.clock().toISOString();
      const queuedItem: QueuedPrompt = {
        id: randomUUID(),
        content,
        ...(input.attachments?.length ? { attachments: structuredClone(input.attachments) } : {}),
        createdAt: now,
        updatedAt: now,
      };
      session.queue.push(queuedItem);
      session.updatedAt = now;
      await this.store.save();
      this.emit(sessionId, {
        type: "queue_updated",
        sessionId,
        queue: structuredClone(session.queue),
      });
      return {
        ok: true,
        queued: true,
        queuedItem: structuredClone(queuedItem),
        queue: structuredClone(session.queue),
      };
    }

    return this.startTurnInternal(session, { content, attachments: input.attachments, category: input.category });
  }

  private async startTurnInternal(
    session: ChatSession,
    input: { content?: string; attachments?: AttachmentInput[]; category?: string; skipUserMessage?: boolean },
  ): Promise<{
    ok: true;
    queued: false;
    turnId: string;
    userMessage: ChatMessage;
    assistantMessage: ChatMessage;
    route: RouteRecord;
  }> {
    const now = this.clock().toISOString();
    let userMessage: ChatMessage;
    if (input.skipUserMessage) {
      const lastUser = [...session.messages].reverse().find((m) => m.role === "user");
      userMessage =
        lastUser ??
        ({
          id: randomUUID(),
          role: "user",
          content: input.content ?? "Continue",
          status: "complete",
          createdAt: now,
          updatedAt: now,
        } satisfies ChatMessage);
    } else {
      userMessage = {
        id: randomUUID(),
        role: "user",
        content: input.content ?? "",
        ...(input.attachments?.length ? { attachments: structuredClone(input.attachments) } : {}),
        status: "complete",
        createdAt: now,
        updatedAt: now,
      };
      session.messages.push(userMessage);
    }

    const route = await this.connectors.resolveRoute({
      category: input.category,
      preferredConnectorId: session.connectorId,
      preferredModelId: session.modelId,
    });

    const turnId = randomUUID();
    const assistantMessage: ChatMessage = {
      id: randomUUID(),
      role: "assistant",
      content: "",
      status: "streaming",
      route,
      createdAt: now,
      updatedAt: now,
    };

    session.messages.push(assistantMessage);
    session.activeTurnId = turnId;
    session.updatedAt = now;
    await this.store.save();

    const controller = new AbortController();
    const done = this.runServerTurn(session, turnId, assistantMessage, route, input.attachments, controller.signal);
    this.activeRuns.set(session.id, { turnId, controller, done });

    return {
      ok: true,
      queued: false,
      turnId,
      userMessage: structuredClone(userMessage),
      assistantMessage: structuredClone(assistantMessage),
      route: structuredClone(route),
    };
  }

  private async runServerTurn(
    session: ChatSession,
    turnId: string,
    assistantMessage: ChatMessage,
    route: RouteRecord,
    attachments: AttachmentInput[] | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    this.emit(session.id, {
      type: "turn_start",
      sessionId: session.id,
      turnId,
      messageId: assistantMessage.id,
      route: structuredClone(route),
    });

    const adapter = this.connectors.get(route.connectorId);
    if (!adapter) {
      await this.failTurnWithSystemCard(session, turnId, assistantMessage, route, {
        code: "connector_not_found",
        cause: `Connector '${route.connectorId}' is unavailable.`,
        fix: "Select another connector in the session header.",
        action: "switch_model",
        retryable: false,
      });
      await this.finishRunAndDrainQueue(session, turnId);
      return;
    }
    if (!this.connectors.isEnabled(route.connectorId)) {
      await this.failTurnWithSystemCard(session, turnId, assistantMessage, route, {
        code: "connector_disabled",
        cause: `Connector '${route.connectorId}' is disabled.`,
        fix: "Enable this connector or switch the session to an enabled connector.",
        action: "switch_model",
        retryable: false,
      });
      await this.finishRunAndDrainQueue(session, turnId);
      return;
    }

    const history = session.messages
      .filter((m) => m.id !== assistantMessage.id && m.role !== "system" && m.status !== "error")
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
        ...(m.attachments ? { attachments: m.attachments } : {}),
      }));

    let runtimeError: StructuredConnectorError | null = null;
    let tokensThisTurn = estimateTokens(history[history.length - 1]?.content ?? "");
    let receivedUsage = false;

    const turnRequest = {
      sessionId: session.id,
      turnId,
      model: route.modelId,
      effort: session.effort,
      room: session.room,
      messages: history,
      attachments,
      budgetRemainingTokens: Math.max(0, session.budget.maxTokens - session.budget.usedTokens),
    };

    // A-045: enforce egress policy at the actual connector dispatch boundary before any outbound action.
    let eventStream: AsyncIterable<ConnectorEvent>;
    if (this.egressPolicy) {
      if (!adapter.egress?.host || !adapter.egress?.trigger) {
        await this.failTurnWithSystemCard(session, turnId, assistantMessage, route, {
          code: "egress_metadata_missing",
          cause: `${adapter.label} does not declare an exact egress host and trigger.`,
          fix: "Declare host and trigger metadata on the adapter; unknown targets fail closed.",
          action: "check_connector",
          retryable: false,
        });
        await this.finishRunAndDrainQueue(session, turnId);
        return;
      }
      try {
        eventStream = await runWithEgressPolicy(
          this.egressPolicy,
          adapter.egress.host,
          adapter.egress.trigger,
          () => adapter.stream(turnRequest, { signal }),
        );
      } catch (err: unknown) {
        const isDenied = err instanceof EgressDeniedError;
        await this.failTurnWithSystemCard(session, turnId, assistantMessage, route, {
          code: isDenied ? "egress_denied" : "egress_invalid_target",
          cause: err instanceof Error ? err.message : "Outbound connector call denied by egress policy.",
          fix: isDenied
            ? `Enable '${adapter.egress.host}' (${adapter.egress.trigger}) in the Egress panel to allow this connector.`
            : "Configure a valid exact hostname and trigger on the connector adapter.",
          action: "check_connector",
          retryable: isDenied,
        });
        await this.finishRunAndDrainQueue(session, turnId);
        return;
      }
    } else {
      eventStream = adapter.stream(turnRequest, { signal });
    }

    try {
      for await (const event of eventStream) {
        if (signal.aborted) break;

        if (event.type === "delta") {
          assistantMessage.content += event.text;
          assistantMessage.updatedAt = this.clock().toISOString();
          if (!receivedUsage) tokensThisTurn += estimateTokens(event.text);
          this.emit(session.id, {
            type: "delta",
            sessionId: session.id,
            turnId,
            messageId: assistantMessage.id,
            text: event.text,
          });
          await this.store.save();
        } else if (event.type === "thinking") {
          assistantMessage.thinking = (assistantMessage.thinking ?? "") + event.text;
          assistantMessage.updatedAt = this.clock().toISOString();
          this.emit(session.id, {
            type: "thinking",
            sessionId: session.id,
            turnId,
            messageId: assistantMessage.id,
            text: event.text,
          });
          await this.store.save();
        } else if (event.type === "tool_call") {
          const guard = evaluateToolGuard(event.name, event.args, this.approvals.listLockedTools());
          const record: ToolCallRecord = {
            id: event.id,
            name: event.name,
            args: structuredClone(event.args),
            state: guard.allowed ? "running" : "refused",
            startedAt: this.clock().toISOString(),
            ...(guard.allowed ? {} : { error: guard.reason, durationMs: 0 }),
          };
          assistantMessage.toolCalls = [...(assistantMessage.toolCalls ?? []), record];
          assistantMessage.updatedAt = this.clock().toISOString();
          this.emit(session.id, {
            type: "tool_update",
            sessionId: session.id,
            turnId,
            messageId: assistantMessage.id,
            tool: structuredClone(record),
          });
          await this.store.save();
        } else if (event.type === "tool_result") {
          const tools = assistantMessage.toolCalls ?? [];
          let target = tools.find((t) => t.id === event.id);
          if (!target) {
            target = {
              id: event.id,
              name: event.name,
              args: {},
              state: event.error ? "error" : "done",
              startedAt: this.clock().toISOString(),
            };
            tools.push(target);
            assistantMessage.toolCalls = tools;
          }
          if (target.state !== "refused") {
            target.state = event.error ? "error" : "done";
            target.durationMs = event.durationMs;
            target.result = event.result;
            if (event.error) target.error = event.error;
          }
          assistantMessage.updatedAt = this.clock().toISOString();
          this.emit(session.id, {
            type: "tool_update",
            sessionId: session.id,
            turnId,
            messageId: assistantMessage.id,
            tool: structuredClone(target),
          });
          await this.store.save();
        } else if (event.type === "approval_required") {
          const submission = await this.approvals.submit({
            sessionId: session.id,
            turnId,
            connectorId: route.connectorId,
            toolName: event.toolName,
            actionSummary: event.actionSummary,
            payload: event.payload,
          });
          const toolRec: ToolCallRecord = {
            id: randomUUID(),
            name: event.toolName,
            args: structuredClone(event.payload),
            state: submission.ok ? (submission.autoApproved ? "done" : "waiting_approval") : "refused",
            startedAt: this.clock().toISOString(),
            ...(submission.ok
              ? { approvalId: submission.item.id }
              : { error: submission.reason, durationMs: 0 }),
          };
          assistantMessage.toolCalls = [...(assistantMessage.toolCalls ?? []), toolRec];
          assistantMessage.updatedAt = this.clock().toISOString();
          await this.store.save();

          this.emit(session.id, {
            type: "tool_update",
            sessionId: session.id,
            turnId,
            messageId: assistantMessage.id,
            tool: structuredClone(toolRec),
          });

          if (submission.ok && !submission.autoApproved) {
            this.emit(session.id, {
              type: "approval_pending",
              sessionId: session.id,
              turnId,
              approval: structuredClone(submission.item),
            });
            const decision = await this.approvals.waitForDecision(submission.item.id, signal);
            if (!decision || signal.aborted) break;
            toolRec.state = decision.status === "approved" || decision.status === "edited" ? "done" : "refused";
            toolRec.result = decision.status === "edited" ? decision.editedPayload : decision.status;
            if (decision.status === "rejected" || decision.status === "sent_back") {
              toolRec.error = decision.note ?? `Owner ${decision.status} this action.`;
            }
            toolRec.durationMs = Math.max(0, this.clock().getTime() - Date.parse(toolRec.startedAt));
            assistantMessage.updatedAt = this.clock().toISOString();
            await this.store.save();
            this.emit(session.id, {
              type: "tool_update",
              sessionId: session.id,
              turnId,
              messageId: assistantMessage.id,
              tool: structuredClone(toolRec),
            });
          }
        } else if (event.type === "usage") {
          receivedUsage = true;
          tokensThisTurn = Math.max(0, event.inputTokens + event.outputTokens);
        } else if (event.type === "error") {
          runtimeError = event.error;
          break;
        } else if (event.type === "done") {
          break;
        }
      }
    } catch (err: unknown) {
      if (!signal.aborted) {
        runtimeError = {
          code: "connector_exception",
          cause: err instanceof Error ? err.message : String(err),
          fix: "Check connector health and retry.",
          action: "check_connector",
          retryable: true,
        };
      }
    }

    if (signal.aborted) {
      assistantMessage.status = "stopped";
      assistantMessage.route = this.connectors.routing.markRouteFailed(route, "stopped_by_user");
      assistantMessage.updatedAt = this.clock().toISOString();
      await this.store.save();
      this.emit(session.id, {
        type: "turn_end",
        sessionId: session.id,
        turnId,
        messageId: assistantMessage.id,
        status: "stopped",
      });
    } else if (runtimeError) {
      this.connectors.recordTransportFailure(route.connectorId, runtimeError.cause);
      await this.failTurnWithSystemCard(session, turnId, assistantMessage, route, runtimeError);
    } else {
      this.connectors.recordTransportSuccess(route.connectorId);
      assistantMessage.status = "complete";
      assistantMessage.route = this.connectors.routing.markRouteCompleted(route);
      assistantMessage.updatedAt = this.clock().toISOString();
      session.budget.usedTokens += tokensThisTurn;
      if (session.budget.usedTokens >= session.budget.maxTokens) {
        session.budget.status = "reached";
      }
      session.updatedAt = this.clock().toISOString();
      await this.store.save();
      this.emit(session.id, {
        type: "turn_end",
        sessionId: session.id,
        turnId,
        messageId: assistantMessage.id,
        status: "complete",
      });
      if (session.budget.status === "reached") {
        this.emit(session.id, {
          type: "budget_reached",
          sessionId: session.id,
          budget: structuredClone(session.budget),
          actions: ["keep_going", "compact", "new_session"],
        });
      }
    }

    await this.finishRunAndDrainQueue(session, turnId);
  }

  /**
   * A-016: Runtime errors are NEVER shown as the agent's words.
   * If the assistant produced no text before failing, remove the empty assistant
   * placeholder and store a dedicated system error card with cause, fix, and action.
   */
  private async failTurnWithSystemCard(
    session: ChatSession,
    turnId: string,
    assistantMessage: ChatMessage,
    route: RouteRecord,
    error: StructuredConnectorError,
  ): Promise<void> {
    const now = this.clock().toISOString();
    const failedRoute = this.connectors.routing.markRouteFailed(route, error.code);
    if (!assistantMessage.content.trim() && !(assistantMessage.toolCalls?.length)) {
      const idx = session.messages.findIndex((m) => m.id === assistantMessage.id);
      if (idx !== -1) session.messages.splice(idx, 1);
    } else {
      assistantMessage.status = "error";
      assistantMessage.route = failedRoute;
      assistantMessage.updatedAt = now;
    }

    const systemCard: ChatMessage = {
      id: randomUUID(),
      role: "system",
      content: `${error.cause} ${error.fix}`,
      status: "error",
      error,
      route: failedRoute,
      createdAt: now,
      updatedAt: now,
    };
    session.messages.push(systemCard);
    session.updatedAt = now;
    await this.store.save();

    this.emit(session.id, {
      type: "system_error",
      sessionId: session.id,
      turnId,
      messageId: systemCard.id,
      error,
    });
    this.emit(session.id, {
      type: "turn_end",
      sessionId: session.id,
      turnId,
      messageId: systemCard.id,
      status: "error",
    });
  }

  private async finishRunAndDrainQueue(session: ChatSession, turnId: string): Promise<void> {
    const current = this.activeRuns.get(session.id);
    if (current?.turnId === turnId) {
      this.activeRuns.delete(session.id);
    }
    session.activeTurnId = null;
    session.updatedAt = this.clock().toISOString();
    await this.store.save();

    // Drain next queued prompt automatically if budget allows, connector is enabled, and queue is non-empty
    if (session.queue.length > 0 && session.budget.status !== "reached") {
      if (!this.connectors.isEnabled(session.connectorId)) {
        return;
      }
      const nextPrompt = session.queue.shift()!;
      await this.store.save();
      this.emit(session.id, {
        type: "queue_updated",
        sessionId: session.id,
        queue: structuredClone(session.queue),
      });
      try {
        await this.startTurnInternal(session, {
          content: nextPrompt.content,
          attachments: nextPrompt.attachments,
        });
      } catch {
        // If no enabled connector is available during drain, leave session idle cleanly.
      }
    }
  }

  /**
   * Explicit Stop (A-010, A-012): the ONLY action that aborts an active turn.
   */
  stopTurn(sessionId: string): boolean {
    const run = this.activeRuns.get(sessionId);
    if (!run) return false;
    run.controller.abort();
    return true;
  }

  async waitForIdle(sessionId: string): Promise<void> {
    while (this.activeRuns.has(sessionId)) {
      const run = this.activeRuns.get(sessionId);
      if (!run) break;
      await run.done;
    }
  }

  async updateQueuedPrompt(
    sessionId: string,
    itemId: string,
    content: string,
  ): Promise<{ ok: true; item: QueuedPrompt; queue: QueuedPrompt[] } | { ok: false; status: number; code: string }> {
    const session = this.findSessionRef(sessionId);
    if (!session) return { ok: false, status: 404, code: "not_found" };
    const trimmed = content.trim();
    if (!trimmed) return { ok: false, status: 400, code: "empty_prompt" };
    const item = session.queue.find((q) => q.id === itemId);
    if (!item) return { ok: false, status: 404, code: "not_found" };
    item.content = trimmed;
    item.updatedAt = this.clock().toISOString();
    await this.store.save();
    this.emit(sessionId, { type: "queue_updated", sessionId, queue: structuredClone(session.queue) });
    return { ok: true, item: structuredClone(item), queue: structuredClone(session.queue) };
  }

  async removeQueuedPrompt(
    sessionId: string,
    itemId: string,
  ): Promise<{ ok: true; queue: QueuedPrompt[] } | { ok: false; status: number; code: string }> {
    const session = this.findSessionRef(sessionId);
    if (!session) return { ok: false, status: 404, code: "not_found" };
    const idx = session.queue.findIndex((q) => q.id === itemId);
    if (idx === -1) return { ok: false, status: 404, code: "not_found" };
    session.queue.splice(idx, 1);
    await this.store.save();
    this.emit(sessionId, { type: "queue_updated", sessionId, queue: structuredClone(session.queue) });
    return { ok: true, queue: structuredClone(session.queue) };
  }

  // A-013: Edit, Regenerate, Continue, Fork
  async editMessage(
    sessionId: string,
    messageId: string,
    content: string,
    rerun = true,
  ): Promise<{ ok: true; session: ChatSession; turnId?: string } | { ok: false; status: number; code: string }> {
    const session = this.findSessionRef(sessionId);
    if (!session) return { ok: false, status: 404, code: "not_found" };
    if (this.activeRuns.has(sessionId)) return { ok: false, status: 409, code: "turn_active" };
    const idx = session.messages.findIndex((m) => m.id === messageId && m.role === "user");
    if (idx === -1) return { ok: false, status: 404, code: "not_found" };
    const trimmed = content.trim();
    if (!trimmed) return { ok: false, status: 400, code: "empty_prompt" };
    if (rerun && !this.connectors.isEnabled(session.connectorId)) {
      const code = this.connectors.listEnabledAdapters().length === 0 ? "no_enabled_connector" : "connector_disabled";
      return { ok: false, status: 422, code };
    }

    session.messages[idx]!.content = trimmed;
    session.messages[idx]!.updatedAt = this.clock().toISOString();
    session.messages = session.messages.slice(0, idx + 1);
    session.updatedAt = this.clock().toISOString();
    await this.store.save();

    if (rerun) {
      try {
        const started = await this.startTurnInternal(session, { skipUserMessage: true });
        return { ok: true, session: structuredClone(session), turnId: started.turnId };
      } catch (err: unknown) {
        const code = err instanceof Error && err.message === "no_enabled_connector" ? "no_enabled_connector" : "connector_disabled";
        return { ok: false, status: 422, code };
      }
    }
    return { ok: true, session: structuredClone(session) };
  }

  async regenerate(
    sessionId: string,
    messageId?: string,
  ): Promise<{ ok: true; session: ChatSession; turnId: string } | { ok: false; status: number; code: string }> {
    const session = this.findSessionRef(sessionId);
    if (!session) return { ok: false, status: 404, code: "not_found" };
    if (this.activeRuns.has(sessionId)) return { ok: false, status: 409, code: "turn_active" };
    if (!this.connectors.isEnabled(session.connectorId)) {
      const code = this.connectors.listEnabledAdapters().length === 0 ? "no_enabled_connector" : "connector_disabled";
      return { ok: false, status: 422, code };
    }

    let cutIdx = -1;
    if (messageId) {
      cutIdx = session.messages.findIndex((m) => m.id === messageId);
      if (cutIdx === -1) return { ok: false, status: 404, code: "not_found" };
    } else {
      for (let i = session.messages.length - 1; i >= 0; i--) {
        if (session.messages[i]!.role !== "user") {
          cutIdx = i;
          break;
        }
      }
    }

    if (cutIdx !== -1) {
      session.messages = session.messages.slice(0, cutIdx);
    }
    if (!session.messages.some((m) => m.role === "user")) {
      return { ok: false, status: 422, code: "no_user_message" };
    }
    session.updatedAt = this.clock().toISOString();
    await this.store.save();
    try {
      const started = await this.startTurnInternal(session, { skipUserMessage: true });
      return { ok: true, session: structuredClone(session), turnId: started.turnId };
    } catch (err: unknown) {
      const code = err instanceof Error && err.message === "no_enabled_connector" ? "no_enabled_connector" : "connector_disabled";
      return { ok: false, status: 422, code };
    }
  }

  async continueTurn(
    sessionId: string,
  ): Promise<{ ok: true; session: ChatSession; turnId: string } | { ok: false; status: number; code: string }> {
    const session = this.findSessionRef(sessionId);
    if (!session) return { ok: false, status: 404, code: "not_found" };
    if (this.activeRuns.has(sessionId)) return { ok: false, status: 409, code: "turn_active" };
    if (!this.connectors.isEnabled(session.connectorId)) {
      const code = this.connectors.listEnabledAdapters().length === 0 ? "no_enabled_connector" : "connector_disabled";
      return { ok: false, status: 422, code };
    }
    if (session.messages.length === 0) return { ok: false, status: 422, code: "no_messages" };
    try {
      const started = await this.startTurnInternal(session, { content: "Continue from where you left off." });
      return { ok: true, session: structuredClone(session), turnId: started.turnId };
    } catch (err: unknown) {
      const code = err instanceof Error && err.message === "no_enabled_connector" ? "no_enabled_connector" : "connector_disabled";
      return { ok: false, status: 422, code };
    }
  }

  async forkSession(
    sessionId: string,
    upToMessageId?: string,
  ): Promise<{ ok: true; session: ChatSession } | { ok: false; status: number; code: string }> {
    const source = this.findSessionRef(sessionId);
    if (!source) return { ok: false, status: 404, code: "not_found" };

    let copiedMessages = structuredClone(source.messages);
    if (upToMessageId) {
      const idx = copiedMessages.findIndex((m) => m.id === upToMessageId);
      if (idx === -1) return { ok: false, status: 404, code: "not_found" };
      copiedMessages = copiedMessages.slice(0, idx + 1);
    }

    const now = this.clock().toISOString();
    const forked: ChatSession = {
      id: randomUUID(),
      title: `${source.title} (fork)`,
      connectorId: source.connectorId,
      modelId: source.modelId,
      effort: source.effort,
      room: source.room,
      budget: structuredClone(source.budget),
      messages: copiedMessages.map((m) => ({ ...m, id: randomUUID() })),
      queue: [],
      activeTurnId: null,
      forkedFrom: { sessionId: source.id, ...(upToMessageId ? { messageId: upToMessageId } : {}) },
      createdAt: now,
      updatedAt: now,
    };

    this.store.getState().sessions.unshift(forked);
    await this.store.save();
    return { ok: true, session: structuredClone(forked) };
  }

  // A-017: Budget end-state actions (keep_going, compact, new_session)
  async applyBudgetAction(
    sessionId: string,
    action: "keep_going" | "compact" | "new_session",
  ): Promise<{ ok: true; session: ChatSession } | { ok: false; status: number; code: string }> {
    const session = this.findSessionRef(sessionId);
    if (!session) return { ok: false, status: 404, code: "not_found" };

    if (action === "keep_going") {
      session.budget.maxTokens += Math.max(this.defaultMaxTokens, session.budget.usedTokens);
      session.budget.status = "ok";
      session.updatedAt = this.clock().toISOString();
      await this.store.save();
      return { ok: true, session: structuredClone(session) };
    }

    if (action === "compact") {
      const keep = session.messages.slice(-2);
      const summary: ChatMessage = {
        id: randomUUID(),
        role: "system",
        content: `Compacted ${Math.max(0, session.messages.length - keep.length)} earlier messages to free context budget.`,
        status: "complete",
        createdAt: this.clock().toISOString(),
        updatedAt: this.clock().toISOString(),
      };
      session.messages = [summary, ...keep];
      session.budget.usedTokens = Math.min(Math.floor(session.budget.maxTokens * 0.2), estimateTokens(JSON.stringify(keep)));
      session.budget.status = "ok";
      session.updatedAt = this.clock().toISOString();
      await this.store.save();
      return { ok: true, session: structuredClone(session) };
    }

    const created = await this.createSession({
      title: `${session.title} (continued)`,
      connectorId: session.connectorId,
      modelId: session.modelId,
      effort: session.effort,
      room: session.room,
      maxTokens: this.defaultMaxTokens,
    });
    if (!created.ok) return { ok: false, status: created.status, code: created.code };
    return { ok: true, session: created.session };
  }

  async shutdown(): Promise<void> {
    for (const run of this.activeRuns.values()) {
      run.controller.abort();
    }
    await Promise.allSettled([...this.activeRuns.values()].map((r) => r.done));
  }
}
