// Slice 2 chat/agent panel: session list, messages, connector choice, approvals, compose.
// Standalone: only type imports, so Bun.Transpiler can serve it as-is (no bundling, like client.ts).
import type { ApprovalItem, ChatMessage, ChatSession, ChatStreamEvent, QueuedPrompt } from "../../chat/src/types.ts";
import type { ConnectorSnapshot } from "../../connectors/src/index.ts";

export type ChatPanelLanguage = "en" | "pl";

export type ChatPanelState = {
  sessions: ChatSession[];
  activeId: string | null;
  connectors: ConnectorSnapshot[];
  /** Connector/model chosen for the next new session (an active session carries its own). */
  pick: { connectorId: string; modelId: string } | null;
  approvals: ApprovalItem[];
  editing: { id: string; draft: string; error: string | null } | null;
  error: string | null;
  status: string;
  busy: boolean;
};

export class ChatApiError extends Error {
  constructor(readonly code: string, readonly detail: string | null, readonly status: number) { super(detail || code); }
}

type Json = Record<string, unknown>;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function createChatApi(fetchImpl: FetchLike = (input, init) => fetch(input, init)) {
  async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const init: RequestInit = { method };
    if (body !== undefined) { init.headers = { "content-type": "application/json" }; init.body = JSON.stringify(body); }
    const res = await fetchImpl(path, init);
    let data: Json;
    try { data = await res.json() as Json; } catch { throw new ChatApiError("invalid_response", null, res.status); }
    if (!res.ok || data.ok === false) throw new ChatApiError(String(data.error ?? "request_failed"), typeof data.cause === "string" ? data.cause : null, res.status);
    return data as T;
  }
  const s = (id: string) => `/api/chat/sessions/${encodeURIComponent(id)}`;
  return {
    connectors: () => call<{ connectors: ConnectorSnapshot[] }>("/api/connectors").then(r => r.connectors),
    sessions: () => call<{ sessions: ChatSession[] }>("/api/chat/sessions").then(r => r.sessions),
    createSession: (input: { connectorId?: string; modelId?: string; title?: string }) =>
      call<{ session: ChatSession }>("/api/chat/sessions", "POST", input).then(r => r.session),
    updateSession: (id: string, patch: { connectorId?: string; modelId?: string; title?: string }) =>
      call<{ session: ChatSession }>(s(id), "PATCH", patch).then(r => r.session),
    sendTurn: (id: string, content: string) =>
      call<{ queued: boolean; queue?: QueuedPrompt[]; turnId?: string }>(`${s(id)}/turns`, "POST", { content }),
    stop: (id: string) => call<{ stopped: boolean }>(`${s(id)}/stop`, "POST"),
    pendingApprovals: () => call<{ approvals: ApprovalItem[] }>("/api/approvals?status=pending").then(r => r.approvals),
    decide: (id: string, action: "approve" | "reject" | "edit", editedPayload?: Record<string, unknown>) =>
      call<{ approval: ApprovalItem }>(`/api/approvals/${encodeURIComponent(id)}/decide`, "POST",
        action === "edit" ? { action, scope: "once", editedPayload } : { action, scope: "once" }).then(r => r.approval),
    streamUrl: (id: string) => `${s(id)}/stream`,
  };
}
export type ChatApi = ReturnType<typeof createChatApi>;

const dict: Record<ChatPanelLanguage, Record<string, string>> = {
  en: {
    panel: "Chat", sessions: "Sessions", newSession: "New chat", noSessions: "No chats yet. Start one below.",
    connector: "Agent", model: "Model", messages: "Messages", noMessages: "Nothing here yet. Write the first message.",
    compose: "Message", send: "Send", stop: "Stop", sendHint: "Enter sends, Shift+Enter adds a line.",
    approvals: "Waiting for your approval", noApprovals: "Nothing waiting for approval.",
    approve: "Approve", reject: "Reject", edit: "Edit", saveEdit: "Approve edited", cancel: "Cancel", payload: "Action details (JSON)",
    invalidJson: "The details must be a JSON object.", user: "You", assistant: "Agent", system: "System",
    thinking: "Reasoning", streaming: "Writing…", stopped: "Stopped", lost: "Lost when the app closed", queued: "Queued",
    turnStarted: "The agent is answering.", turnEnded: "The answer is finished.", approvalNeeded: "An action needs your approval.",
    approved: "Approved.", rejected: "Rejected.", empty: "Write a message first.", loadFailed: "Could not load the chat.",
    tool_running: "running", tool_waiting_approval: "waiting for approval", tool_done: "done", tool_error: "failed", tool_refused: "refused",
    ready: "ready", installed_only: "not checked", signed_out: "signed out", not_installed: "not installed",
    version_unsupported: "needs update", connected_useless: "not working", error: "error", fix: "Fix:", dismiss: "Dismiss",
  },
  pl: {
    panel: "Czat", sessions: "Rozmowy", newSession: "Nowa rozmowa", noSessions: "Brak rozmów. Zacznij poniżej.",
    connector: "Agent", model: "Model", messages: "Wiadomości", noMessages: "Na razie pusto. Napisz pierwszą wiadomość.",
    compose: "Wiadomość", send: "Wyślij", stop: "Zatrzymaj", sendHint: "Enter wysyła, Shift+Enter dodaje wiersz.",
    approvals: "Czeka na Twoją zgodę", noApprovals: "Nic nie czeka na zgodę.",
    approve: "Zatwierdź", reject: "Odrzuć", edit: "Edytuj", saveEdit: "Zatwierdź po edycji", cancel: "Anuluj", payload: "Szczegóły akcji (JSON)",
    invalidJson: "Szczegóły muszą być obiektem JSON.", user: "Ty", assistant: "Agent", system: "System",
    thinking: "Rozumowanie", streaming: "Pisze…", stopped: "Zatrzymano", lost: "Utracono przy zamknięciu", queued: "W kolejce",
    turnStarted: "Agent odpowiada.", turnEnded: "Odpowiedź gotowa.", approvalNeeded: "Akcja czeka na Twoją zgodę.",
    approved: "Zatwierdzono.", rejected: "Odrzucono.", empty: "Najpierw napisz wiadomość.", loadFailed: "Nie udało się wczytać czatu.",
    tool_running: "w toku", tool_waiting_approval: "czeka na zgodę", tool_done: "gotowe", tool_error: "błąd", tool_refused: "odmowa",
    ready: "gotowy", installed_only: "niesprawdzony", signed_out: "wylogowany", not_installed: "niezainstalowany",
    version_unsupported: "wymaga aktualizacji", connected_useless: "nie działa", error: "błąd", fix: "Naprawa:", dismiss: "Zamknij",
  },
};
export const chatPanelText = (lang: ChatPanelLanguage, key: string): string => dict[lang][key] ?? key;

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const safe = (v: unknown): string => String(v).replace(/[&<>"']/g, c => entities[c] ?? c);

export function createChatPanelState(): ChatPanelState {
  return { sessions: [], activeId: null, connectors: [], pick: null, approvals: [], editing: null, error: null, status: "", busy: false };
}

export const activeSession = (state: ChatPanelState): ChatSession | undefined => state.sessions.find(s => s.id === state.activeId);

function upsert<T extends { id: string }>(list: T[], item: T): void {
  const i = list.findIndex(x => x.id === item.id);
  if (i >= 0) list[i] = item; else list.push(item);
}

function messageOf(state: ChatPanelState, sessionId: string, messageId: string): ChatMessage | undefined {
  return state.sessions.find(s => s.id === sessionId)?.messages.find(m => m.id === messageId);
}

/** Applies one server stream event to the panel state in place. Returns the regions that must re-render. */
export function applyStreamEvent(state: ChatPanelState, event: ChatStreamEvent, lang: ChatPanelLanguage = "en"): Set<"sessions" | "messages" | "approvals" | "status"> {
  const dirty = new Set<"sessions" | "messages" | "approvals" | "status">();
  const now = new Date().toISOString();
  switch (event.type) {
    case "snapshot": upsert(state.sessions, event.session); dirty.add("sessions").add("messages"); break;
    case "turn_start": {
      const session = state.sessions.find(s => s.id === event.sessionId);
      if (session) {
        session.activeTurnId = event.turnId;
        if (!session.messages.some(m => m.id === event.messageId)) session.messages.push({ id: event.messageId, role: "assistant", content: "", status: "streaming", route: event.route, createdAt: now, updatedAt: now });
      }
      state.status = chatPanelText(lang, "turnStarted"); dirty.add("messages").add("status"); break;
    }
    case "delta": case "thinking": {
      const m = messageOf(state, event.sessionId, event.messageId);
      if (m) { if (event.type === "delta") m.content += event.text; else m.thinking = (m.thinking ?? "") + event.text; }
      dirty.add("messages"); break;
    }
    case "tool_update": {
      const m = messageOf(state, event.sessionId, event.messageId);
      if (m) upsert(m.toolCalls ??= [], event.tool);
      dirty.add("messages"); break;
    }
    case "system_error": {
      const m = messageOf(state, event.sessionId, event.messageId);
      if (m) { m.error = event.error; m.status = "error"; }
      state.status = event.error.cause; dirty.add("messages").add("status"); break;
    }
    case "turn_end": {
      const session = state.sessions.find(s => s.id === event.sessionId);
      if (session && session.activeTurnId === event.turnId) session.activeTurnId = null;
      const m = messageOf(state, event.sessionId, event.messageId);
      if (m) m.status = event.status;
      state.status = chatPanelText(lang, "turnEnded"); dirty.add("messages").add("status"); break;
    }
    case "queue_updated": {
      const session = state.sessions.find(s => s.id === event.sessionId);
      if (session) session.queue = event.queue;
      dirty.add("messages"); break;
    }
    case "approval_pending":
      upsert(state.approvals, event.approval); state.status = chatPanelText(lang, "approvalNeeded"); dirty.add("approvals").add("status"); break;
    case "approval_decided":
      state.approvals = state.approvals.filter(a => a.id !== event.approval.id);
      if (state.editing?.id === event.approval.id) state.editing = null;
      dirty.add("approvals"); break;
    case "budget_reached": {
      const session = state.sessions.find(s => s.id === event.sessionId);
      if (session) session.budget = event.budget;
      dirty.add("messages"); break;
    }
  }
  return dirty;
}

export function renderSessionList(state: ChatPanelState, lang: ChatPanelLanguage): string {
  if (!state.sessions.length) return `<p class="cp-empty">${safe(chatPanelText(lang, "noSessions"))}</p>`;
  const sorted = [...state.sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return `<ul class="cp-session-list">${sorted.map(s => {
    const active = s.id === state.activeId;
    return `<li><button type="button" class="cp-session${active ? " active" : ""}" data-cp-action="select" data-cp-id="${safe(s.id)}"${active ? ' aria-current="true"' : ""}><span class="cp-session-title">${safe(s.title)}</span><span class="cp-session-meta">${safe(s.connectorId)} · ${safe(s.modelId)}${s.activeTurnId ? " · " + safe(chatPanelText(lang, "streaming")) : ""}</span></button></li>`;
  }).join("")}</ul>`;
}

function renderMessage(m: ChatMessage, lang: ChatPanelLanguage): string {
  const tools = m.toolCalls?.length
    ? `<ul class="cp-tools">${m.toolCalls.map(tc => `<li class="cp-tool cp-tool-${safe(tc.state)}"><code>${safe(tc.name)}</code> <span>${safe(chatPanelText(lang, "tool_" + tc.state))}</span>${tc.error ? ` <span class="cp-tool-error">${safe(tc.error)}</span>` : ""}</li>`).join("")}</ul>` : "";
  const thinking = m.thinking ? `<details class="cp-thinking"><summary>${safe(chatPanelText(lang, "thinking"))}</summary><div class="cp-text">${safe(m.thinking)}</div></details>` : "";
  const state = m.status === "streaming" || m.status === "stopped" || m.status === "lost" ? `<span class="cp-msg-state">${safe(chatPanelText(lang, m.status))}</span>` : "";
  const error = m.error ? `<div class="cp-msg-error" role="note"><strong>${safe(m.error.cause)}</strong>${m.error.fix ? ` <span>${safe(chatPanelText(lang, "fix"))} ${safe(m.error.fix)}</span>` : ""}</div>` : "";
  return `<article class="cp-msg cp-msg-${safe(m.role)}" data-cp-message="${safe(m.id)}"><header><span class="cp-msg-role">${safe(chatPanelText(lang, m.role))}</span>${state}</header>${thinking}<div class="cp-text">${safe(m.content)}</div>${tools}${error}</article>`;
}

export function renderMessages(session: ChatSession | undefined, lang: ChatPanelLanguage): string {
  if (!session || !session.messages.length) return `<p class="cp-empty">${safe(chatPanelText(lang, "noMessages"))}</p>`;
  const queue = session.queue.length
    ? `<ol class="cp-queue" aria-label="${safe(chatPanelText(lang, "queued"))}">${session.queue.map(q => `<li><span class="cp-msg-state">${safe(chatPanelText(lang, "queued"))}</span> ${safe(q.content)}</li>`).join("")}</ol>` : "";
  return session.messages.map(m => renderMessage(m, lang)).join("") + queue;
}

export function renderApprovals(state: ChatPanelState, lang: ChatPanelLanguage): string {
  const pending = state.approvals.filter(a => a.status === "pending");
  if (!pending.length) return `<p class="cp-empty">${safe(chatPanelText(lang, "noApprovals"))}</p>`;
  const t = (k: string) => safe(chatPanelText(lang, k));
  return `<ul class="cp-approval-list">${pending.map(a => {
    const id = safe(a.id), editing = state.editing?.id === a.id ? state.editing : null;
    const session = state.sessions.find(s => s.id === a.sessionId);
    const body = editing
      ? `<label class="cp-label" for="cp-edit-${id}">${t("payload")}</label><textarea class="cp-input cp-edit" id="cp-edit-${id}" data-cp-edit="${id}" rows="6" spellcheck="false"${editing.error ? ` aria-invalid="true" aria-describedby="cp-edit-error-${id}"` : ""}>${safe(editing.draft)}</textarea>${editing.error ? `<p class="cp-field-error" id="cp-edit-error-${id}" role="alert">${safe(editing.error)}</p>` : ""}<div class="cp-actions"><button type="button" class="button primary" data-cp-action="save-edit" data-cp-id="${id}">${t("saveEdit")}</button><button type="button" class="button secondary" data-cp-action="cancel-edit" data-cp-id="${id}">${t("cancel")}</button></div>`
      : `<pre class="cp-payload">${safe(JSON.stringify(a.payload, null, 2))}</pre><div class="cp-actions"><button type="button" class="button primary" data-cp-action="approve" data-cp-id="${id}">${t("approve")}</button><button type="button" class="button secondary" data-cp-action="edit" data-cp-id="${id}">${t("edit")}</button><button type="button" class="button secondary cp-danger" data-cp-action="reject" data-cp-id="${id}">${t("reject")}</button></div>`;
    return `<li class="cp-approval" aria-labelledby="cp-approval-${id}"><h4 id="cp-approval-${id}">${safe(a.actionSummary)}</h4><p class="cp-session-meta"><code>${safe(a.toolName)}</code> · ${safe(a.connectorId)}${session ? " · " + safe(session.title) : ""}</p>${body}</li>`;
  }).join("")}</ul>`;
}

export function renderConnectorOptions(state: ChatPanelState, lang: ChatPanelLanguage): { connectors: string; models: string } {
  const session = activeSession(state);
  const connectorId = session?.connectorId ?? state.pick?.connectorId ?? state.connectors[0]?.id ?? "";
  const modelId = session?.modelId ?? state.pick?.modelId ?? "";
  const known = state.connectors.some(c => c.id === connectorId);
  const connectors = (known ? "" : connectorId ? `<option value="${safe(connectorId)}" selected>${safe(connectorId)}</option>` : "")
    + state.connectors.map(c => `<option value="${safe(c.id)}"${c.id === connectorId ? " selected" : ""}>${safe(c.crew?.name || c.label)} (${safe(chatPanelText(lang, c.health.transportState))})</option>`).join("");
  const models = state.connectors.find(c => c.id === connectorId)?.models ?? [];
  const modelKnown = models.some(m => m.id === modelId);
  const modelOptions = (modelKnown || !modelId ? "" : `<option value="${safe(modelId)}" selected>${safe(modelId)}</option>`)
    + models.map(m => `<option value="${safe(m.id)}"${m.id === modelId ? " selected" : ""}>${safe(m.label)}${m.local ? " · local" : ""}</option>`).join("");
  return { connectors, models: modelOptions };
}

export type ChatPanelOptions = {
  lang?: ChatPanelLanguage;
  api?: ChatApi;
  /** Injected for tests; defaults to the browser EventSource. */
  eventSource?: (url: string) => EventSource;
  /** Session to open first; otherwise the most recently updated one. */
  initialSessionId?: string;
};

export type ChatPanelHandle = {
  readonly state: ChatPanelState;
  setLanguage(lang: ChatPanelLanguage): void;
  selectSession(id: string): void;
  refresh(): Promise<void>;
  destroy(): void;
};

const STREAM_EVENTS: ChatStreamEvent["type"][] = ["snapshot", "turn_start", "delta", "thinking", "tool_update", "approval_pending", "approval_decided", "queue_updated", "budget_reached", "system_error", "turn_end"];

/** Mounts the panel into `root` (replacing its content). The host owns where `root` sits and when it is shown. */
export function mountChatPanel(root: HTMLElement, options: ChatPanelOptions = {}): ChatPanelHandle {
  const api = options.api ?? createChatApi();
  const openStream = options.eventSource ?? (url => new EventSource(url));
  const state = createChatPanelState();
  let lang: ChatPanelLanguage = options.lang ?? "en";
  let stream: EventSource | null = null;
  const t = (k: string) => chatPanelText(lang, k);

  root.classList.add("cp-panel");
  root.innerHTML = `
    <section class="cp-sessions" aria-labelledby="cp-sessions-title">
      <div class="cp-head"><h3 id="cp-sessions-title" data-cp-i="sessions"></h3><button type="button" class="button secondary" data-cp-action="new"><span class="icon" data-icon="add" aria-hidden="true"></span><span data-cp-i="newSession"></span></button></div>
      <nav data-cp-region="sessions" aria-labelledby="cp-sessions-title"></nav>
    </section>
    <section class="cp-main" aria-labelledby="cp-messages-title">
      <div class="cp-head cp-pickers">
        <h3 id="cp-messages-title" class="cp-sr" data-cp-i="messages"></h3>
        <label class="cp-label" for="cp-connector" data-cp-i="connector"></label><select class="cp-input" id="cp-connector" data-cp-pick="connector"></select>
        <label class="cp-label" for="cp-model" data-cp-i="model"></label><select class="cp-input" id="cp-model" data-cp-pick="model"></select>
      </div>
      <div class="cp-error hidden" data-cp-region="error" role="alert"></div>
      <div class="cp-messages" data-cp-region="messages" tabindex="0" aria-labelledby="cp-messages-title"></div>
      <section class="cp-approvals" aria-labelledby="cp-approvals-title"><h3 id="cp-approvals-title" data-cp-i="approvals"></h3><div data-cp-region="approvals"></div></section>
      <form class="cp-compose" data-cp-region="compose">
        <label class="cp-sr" for="cp-input" data-cp-i="compose"></label>
        <textarea class="cp-input" id="cp-input" rows="3" aria-describedby="cp-hint"></textarea>
        <p class="cp-hint" id="cp-hint" data-cp-i="sendHint"></p>
        <div class="cp-actions"><button type="button" class="button secondary hidden" data-cp-action="stop" data-cp-i="stop"></button><button type="submit" class="button primary" data-cp-i="send"></button></div>
      </form>
    </section>
    <p class="cp-sr" role="status" aria-live="polite" data-cp-region="status"></p>`;

  const region = (name: string) => root.querySelector<HTMLElement>(`[data-cp-region="${name}"]`)!;
  const input = root.querySelector<HTMLTextAreaElement>("#cp-input")!;
  const connectorSelect = root.querySelector<HTMLSelectElement>("#cp-connector")!;
  const modelSelect = root.querySelector<HTMLSelectElement>("#cp-model")!;
  const stopButton = root.querySelector<HTMLButtonElement>('[data-cp-action="stop"]')!;

  function renderLabels() { root.querySelectorAll<HTMLElement>("[data-cp-i]").forEach(el => { el.textContent = t(el.dataset.cpI ?? ""); }); }
  function renderPickers() { const o = renderConnectorOptions(state, lang); connectorSelect.innerHTML = o.connectors; modelSelect.innerHTML = o.models; }
  function renderMessagesRegion() {
    const box = region("messages"), atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.innerHTML = renderMessages(activeSession(state), lang);
    if (atBottom) box.scrollTop = box.scrollHeight;
    stopButton.classList.toggle("hidden", !activeSession(state)?.activeTurnId);
  }
  function renderApprovalsRegion() {
    region("approvals").innerHTML = renderApprovals(state, lang);
    if (state.editing) root.querySelector<HTMLTextAreaElement>(`[data-cp-edit="${CSS.escape(state.editing.id)}"]`)?.focus();
  }
  function renderError() { const e = region("error"); e.classList.toggle("hidden", !state.error); e.innerHTML = state.error ? `<span>${safe(state.error)}</span><button type="button" data-cp-action="dismiss">${safe(t("dismiss"))}</button>` : ""; }
  function renderAll() { renderLabels(); region("sessions").innerHTML = renderSessionList(state, lang); renderPickers(); renderMessagesRegion(); renderApprovalsRegion(); renderError(); }
  function fail(error: unknown) { state.error = error instanceof ChatApiError ? error.message : t("loadFailed"); renderError(); }
  function announce(text: string) { state.status = text; region("status").textContent = text; }

  function connect(id: string | null) {
    stream?.close(); stream = null;
    if (!id) return;
    stream = openStream(api.streamUrl(id));
    for (const type of STREAM_EVENTS) stream.addEventListener(type, e => {
      let event: ChatStreamEvent;
      try { event = JSON.parse((e as MessageEvent<string>).data) as ChatStreamEvent; } catch { return; }
      const dirty = applyStreamEvent(state, event, lang);
      if (dirty.has("sessions")) { region("sessions").innerHTML = renderSessionList(state, lang); renderPickers(); }
      if (dirty.has("messages")) renderMessagesRegion();
      if (dirty.has("approvals") && !state.editing) renderApprovalsRegion();
      if (dirty.has("status")) region("status").textContent = state.status;
    });
  }

  function selectSession(id: string) {
    if (!state.sessions.some(s => s.id === id)) return;
    state.activeId = id; renderAll(); connect(id);
  }

  async function refresh() {
    try {
      const [connectors, sessions, approvals] = await Promise.all([api.connectors(), api.sessions(), api.pendingApprovals()]);
      Object.assign(state, { connectors, sessions, approvals, error: null });
      const first = options.initialSessionId && sessions.some(s => s.id === options.initialSessionId) ? options.initialSessionId
        : [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.id ?? null;
      if (!state.activeId || !sessions.some(s => s.id === state.activeId)) { state.activeId = first; connect(first); }
      renderAll();
    } catch (error) { fail(error); }
  }

  async function run(work: () => Promise<void>) {
    if (state.busy) return;
    state.busy = true; root.setAttribute("aria-busy", "true");
    try { state.error = null; await work(); } catch (error) { fail(error); }
    finally { state.busy = false; root.removeAttribute("aria-busy"); renderError(); }
  }

  async function newSession(): Promise<ChatSession> {
    const pick = { connectorId: connectorSelect.value || undefined, modelId: modelSelect.value || undefined };
    const session = await api.createSession(pick);
    upsert(state.sessions, session); selectSession(session.id);
    return session;
  }

  async function send() {
    const content = input.value.trim();
    if (!content) { announce(t("empty")); input.focus(); return; }
    await run(async () => {
      const session = activeSession(state) ?? await newSession();
      const res = await api.sendTurn(session.id, content);
      input.value = ""; // cleared only after the server accepted it, so a failed send keeps the text
      if (res.queued && res.queue) { session.queue = res.queue; renderMessagesRegion(); announce(t("queued")); }
    });
    input.focus();
  }

  function onClick(e: MouseEvent) {
    const button = (e.target as Element).closest<HTMLButtonElement>("[data-cp-action]");
    if (!button || !root.contains(button)) return;
    const id = button.dataset.cpId ?? "";
    switch (button.dataset.cpAction) {
      case "select": selectSession(id); break;
      case "new": void run(async () => { await newSession(); input.focus(); }); break;
      case "stop": { const s = activeSession(state); if (s) void run(async () => { await api.stop(s.id); }); break; }
      case "dismiss": state.error = null; renderError(); break;
      case "approve": case "reject": {
        const action = button.dataset.cpAction as "approve" | "reject";
        void run(async () => {
          await api.decide(id, action);
          state.approvals = state.approvals.filter(a => a.id !== id); renderApprovalsRegion();
          announce(t(action === "approve" ? "approved" : "rejected"));
        });
        break;
      }
      case "edit": {
        const item = state.approvals.find(a => a.id === id);
        if (item) { state.editing = { id, draft: JSON.stringify(item.payload, null, 2), error: null }; renderApprovalsRegion(); }
        break;
      }
      case "cancel-edit": state.editing = null; renderApprovalsRegion(); root.querySelector<HTMLButtonElement>(`[data-cp-action="edit"][data-cp-id="${CSS.escape(id)}"]`)?.focus(); break;
      case "save-edit": {
        const editing = state.editing;
        if (!editing) break;
        const parsed = parsePayload(editing.draft);
        if (!parsed) { editing.error = t("invalidJson"); renderApprovalsRegion(); break; }
        void run(async () => {
          await api.decide(id, "edit", parsed);
          state.editing = null; state.approvals = state.approvals.filter(a => a.id !== id); renderApprovalsRegion();
          announce(t("approved"));
        });
        break;
      }
    }
  }
  function onInput(e: Event) {
    const el = e.target as HTMLTextAreaElement;
    if (el.dataset.cpEdit && state.editing?.id === el.dataset.cpEdit) state.editing.draft = el.value;
  }
  function onKey(e: KeyboardEvent) {
    if (e.target === input && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
    if (e.key === "Escape" && state.editing && (e.target as HTMLElement).dataset.cpEdit) { e.preventDefault(); root.querySelector<HTMLButtonElement>('[data-cp-action="cancel-edit"]')?.click(); }
  }
  function onChange(e: Event) {
    const el = e.target as HTMLSelectElement, which = el.dataset.cpPick;
    if (!which) return;
    if (which === "connector") {
      const models = state.connectors.find(c => c.id === el.value)?.models ?? [];
      modelSelect.innerHTML = models.map(m => `<option value="${safe(m.id)}">${safe(m.label)}${m.local ? " · local" : ""}</option>`).join("");
    }
    const pick = { connectorId: connectorSelect.value, modelId: modelSelect.value };
    const session = activeSession(state);
    if (!session) { state.pick = pick; return; }
    void run(async () => { upsert(state.sessions, await api.updateSession(session.id, pick)); region("sessions").innerHTML = renderSessionList(state, lang); renderPickers(); });
  }
  function onSubmit(e: SubmitEvent) { e.preventDefault(); void send(); }

  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  root.addEventListener("keydown", onKey);
  root.addEventListener("change", onChange);
  region("compose").addEventListener("submit", onSubmit);
  renderAll();
  void refresh();

  return {
    state,
    setLanguage(next) { lang = next; renderAll(); },
    selectSession,
    refresh,
    destroy() {
      stream?.close(); stream = null;
      root.removeEventListener("click", onClick); root.removeEventListener("input", onInput);
      root.removeEventListener("keydown", onKey); root.removeEventListener("change", onChange);
      root.innerHTML = ""; root.classList.remove("cp-panel");
    },
  };
}

export function parsePayload(text: string): Record<string, unknown> | null {
  try { const v: unknown = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; }
  catch { return null; }
}
