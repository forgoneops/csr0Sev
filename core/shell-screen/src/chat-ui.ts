type Language = "en" | "pl";
type MotionMode = "full" | "reduced" | "off";
type ActiveTab = "workspaces" | "chat" | "approvals" | "brain";
type ChatSurface = "editorial" | "builder" | "stream" | "operator";
type ChatSurfacePref = "auto" | ChatSurface;

interface ConnectorModel {
  id: string;
  label: string;
  provider: string;
  local: boolean;
  efforts: Array<"low" | "medium" | "high">;
}

interface ConnectorSnapshot {
  id: string;
  label: string;
  protocol: string;
  scope: string;
  capabilities: { streaming: boolean; tools: boolean; thinking: boolean; attachments: string[] };
  crew: { id: string; name: string; role: Record<Language, string>; monogram: string; accent: string; defaultRoom: "lair" | "audience" };
  health: {
    installed: boolean;
    signedIn: boolean;
    proven: boolean;
    transportState: string;
    version: string | null;
    detail: string | null;
  };
  models: ConnectorModel[];
  enabled: boolean;
  custom: boolean;
  primary: boolean;
}

interface ConnectorPreset {
  id: string;
  label: string;
  description: string;
  kind: "openai-http" | "generic-cli" | "webhook";
  scope: "local" | "cloud";
  endpoint?: string;
  apiKeyEnv?: string;
  binary?: string;
  args?: string[];
  models: ConnectorModel[];
  crew?: {
    name?: string;
    role?: Record<Language, string>;
    monogram?: string;
    accent?: string;
    defaultRoom?: "lair" | "audience";
  };
}

interface ToolCallRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  state: string;
  durationMs?: number;
  result?: unknown;
  error?: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  toolCalls?: ToolCallRecord[];
  attachments?: Array<{ id: string; name: string; mimeType: string; sizeBytes: number }>;
  status: string;
  error?: { code: string; cause: string; fix: string; action: string };
  route?: { connectorId: string; modelId: string; reason: string; status: string };
}

interface QueuedPrompt {
  id: string;
  content: string;
}

interface ChatSession {
  id: string;
  title: string;
  connectorId: string;
  modelId: string;
  effort: "low" | "medium" | "high";
  room: "lair" | "audience";
  budget: { maxTokens: number; usedTokens: number; status: "ok" | "reached" };
  messages: ChatMessage[];
  queue: QueuedPrompt[];
  activeTurnId: string | null;
  forkedFrom?: { sessionId: string };
}

interface ApprovalItem {
  id: string;
  sessionId: string;
  connectorId: string;
  toolName: string;
  actionSummary: string;
  payload: Record<string, unknown>;
  status: string;
  decisionScope?: string;
  note?: string;
}

interface ApprovalRule {
  id: string;
  connectorId: string;
  toolName: string;
  effect: string;
}

interface SecretsStatus {
  backend: "keyring" | "file";
  fallback: boolean;
  keyringAvailable: boolean;
  reason: string | null;
  permissionsRepaired: boolean;
}

interface EgressTarget {
  host: string;
  trigger: string;
  enabled: boolean;
  updatedAt: string;
}

const chatDict: Record<Language, Record<string, string>> = {
  en: {
    tabWorkspaces: "Workspaces",
    tabChat: "Chat & Agents",
    tabApprovals: "Approvals",
    motionFull: "Motion: Full",
    motionReduced: "Motion: Reduced",
    motionOff: "Motion: Off",
    crewHeading: "CREW & CONNECTORS",
    probeAll: "Refresh",
    addAgent: "+ Add Agent",
    setPrimary: "Set primary",
    primaryBadge: "Primary",
    primaryEngine: "Primary engine",
    enable: "Enable",
    disable: "Disable",
    removeAgent: "Remove",
    statusDisabled: "Disabled",
    addAgentEyebrow: "PLUGGABLE ENGINE",
    addAgentTitle: "Add Agent",
    surfaceLabel: "Surface",
    surfaceAuto: "Auto",
    surfaceEditorial: "Editorial",
    surfaceBuilder: "Builder",
    surfaceStream: "Stream",
    dialogPresetsLabel: "Presets",
    fieldId: "ID",
    fieldLabel: "Label",
    fieldKind: "Kind",
    fieldScope: "Scope",
    fieldEndpoint: "Endpoint URL",
    fieldApiKeyEnv: "API Key Env Var",
    fieldBinary: "CLI Binary",
    fieldArgs: "CLI Args",
    fieldModelId: "Default Model ID",
    cancel: "Cancel",
    save: "Save",
    connectorSaveError: "Failed to add agent.",
    sessionsHeading: "CONVERSATIONS",
    newChat: "New chat",
    roomLair: "Lair",
    roomAudience: "Audience",
    modelSearch: "Search models or providers…",
    localBadge: "LOCAL",
    effort: "Effort",
    budgetLabel: "Budget",
    budgetReached: "Token budget reached. Choose how to proceed:",
    keepGoing: "Keep going",
    compact: "Compact",
    newSession: "New session",
    thinking: "Thinking",
    toolCalls: "Tool calls",
    copy: "Copy",
    copied: "Copied",
    regenerate: "Regenerate",
    continue: "Continue",
    fork: "Fork",
    edit: "Edit",
    queueHeading: "Queued on server (runs in order)",
    queueEdit: "Edit",
    queueRemove: "Remove",
    promptPlaceholder: "Message Caesar or type / for commands, @ for crew…",
    attach: "Attach",
    commands: "Commands",
    send: "Send",
    stop: "Stop",
    emptyChat: "Start a conversation with Caesar or any connected agent.",
    approvalsHeading: "APPROVAL INBOX",
    approvalsSub: "Only you can approve, edit, send back, or reject agent actions.",
    approveOnce: "Approve once",
    approveAlways: "Always allow",
    editPayload: "Edit",
    sendBack: "Send back",
    reject: "Reject",
    noApprovals: "No pending approvals.",
    rulesHeading: "ALLOW-ALWAYS RULES",
    noRules: "No permanent allow rules yet.",
    revoke: "Revoke",
    retryAction: "Retry",
    switchModelAction: "Switch model",
    checkConnectorAction: "Check connector",
    statusReady: "Ready",
    statusUseless: "Connected (failing)",
    statusSignedOut: "Signed out",
    statusMissing: "Not installed",
    statusUnsupported: "Unsupported version",
    statusError: "Error",
    secretsKeyringReady: "Secrets: OS keyring active",
    secretsFileFallback: "Secrets: file fallback (mode 0600, OS keyring unavailable)",
    secretsRepaired: "File permissions tightened to 0600.",
    egressHeading: "EGRESS POLICY (OUTBOUND HOSTS)",
    egressSub: "Outbound connector calls stay denied until you explicitly allow each exact host and trigger.",
    egressEmpty: "No outbound hosts registered yet.",
    egressAllowed: "Allowed",
    egressDenied: "Denied",
    egressAllowBtn: "Allow",
    egressDenyBtn: "Deny",
  },
  pl: {
    tabWorkspaces: "Obszary",
    tabChat: "Czat i Agenci",
    tabApprovals: "Zgody",
    motionFull: "Ruch: Pełny",
    motionReduced: "Ruch: Ograniczony",
    motionOff: "Ruch: Wył.",
    crewHeading: "ZAŁOGA I KONEKTORY",
    probeAll: "Odśwież",
    addAgent: "+ Dodaj agenta",
    setPrimary: "Ustaw jako główny",
    primaryBadge: "Główny",
    primaryEngine: "Główny silnik",
    enable: "Włącz",
    disable: "Wyłącz",
    removeAgent: "Usuń",
    statusDisabled: "Wyłączony",
    addAgentEyebrow: "SILNIK AGENTÓW",
    addAgentTitle: "Dodaj agenta",
    surfaceLabel: "Widok",
    surfaceAuto: "Auto",
    surfaceEditorial: "Redakcyjny",
    surfaceBuilder: "Deweloperski",
    surfaceStream: "Strumień",
    dialogPresetsLabel: "Gotowe szablony",
    fieldId: "ID",
    fieldLabel: "Nazwa",
    fieldKind: "Typ",
    fieldScope: "Zakres",
    fieldEndpoint: "Adres URL endpointu",
    fieldApiKeyEnv: "Zmienna środowiskowa klucza API",
    fieldBinary: "Plik binarny CLI",
    fieldArgs: "Argumenty CLI",
    fieldModelId: "Domyślne ID modelu",
    cancel: "Anuluj",
    save: "Zapisz",
    connectorSaveError: "Nie udało się dodać agenta.",
    sessionsHeading: "ROZMOWY",
    newChat: "Nowy czat",
    roomLair: "Lair",
    roomAudience: "Audiencja",
    modelSearch: "Szukaj modeli lub dostawców…",
    localBadge: "LOKALNY",
    effort: "Wysiłek",
    budgetLabel: "Budżet",
    budgetReached: "Osiągnięto limit tokenów. Wybierz dalsze działanie:",
    keepGoing: "Kontynuuj dalej",
    compact: "Kompaktuj",
    newSession: "Nowa sesja",
    thinking: "Myślenie",
    toolCalls: "Wywołania narzędzi",
    copy: "Kopiuj",
    copied: "Skopiowano",
    regenerate: "Wygeneruj ponownie",
    continue: "Kontynuuj",
    fork: "Rozwidl",
    edit: "Edytuj",
    queueHeading: "Kolejka na serwerze (wykona się po kolei)",
    queueEdit: "Edytuj",
    queueRemove: "Usuń",
    promptPlaceholder: "Napisz do Cezara lub wpisz / dla poleceń, @ dla załogi…",
    attach: "Załącz",
    commands: "Polecenia",
    send: "Wyślij",
    stop: "Zatrzymaj",
    emptyChat: "Rozpocznij rozmowę z Cezarem lub dowolnym połączonym agentem.",
    approvalsHeading: "SKRZYNKA ZGÓD",
    approvalsSub: "Tylko Ty możesz zatwierdzić, edytować, odesłać lub odrzucić działania agentów.",
    approveOnce: "Zatwierdź raz",
    approveAlways: "Zawsze zezwalaj",
    editPayload: "Edytuj",
    sendBack: "Odeślij",
    reject: "Odrzuć",
    noApprovals: "Brak oczekujących zgód.",
    rulesHeading: "REGUŁY STAŁEGO ZEZWOLENIA",
    noRules: "Brak stałych reguł zezwolenia.",
    revoke: "Cofnij",
    retryAction: "Ponów",
    switchModelAction: "Zmień model",
    checkConnectorAction: "Sprawdź konektor",
    statusReady: "Gotowy",
    statusUseless: "Połączony (błąd)",
    statusSignedOut: "Wylogowany",
    statusMissing: "Brak",
    statusUnsupported: "Zła wersja",
    statusError: "Błąd",
    secretsKeyringReady: "Sekrety: aktywny pęk kluczy OS",
    secretsFileFallback: "Sekrety: zapis w pliku (tryb 0600, brak pęku kluczy OS)",
    secretsRepaired: "Uprawnienia pliku naprawiono do 0600.",
    egressHeading: "POLITYKA EGRESS (HOSTY WYCHODZĄCE)",
    egressSub: "Połączenia wychodzące konektorów są domyślnie zablokowane, dopóki jawnie nie zezwolisz na dokładny host i wyzwalacz.",
    egressEmpty: "Brak zarejestrowanych hostów wychodzących.",
    egressAllowed: "Dozwolone",
    egressDenied: "Zablokowane",
    egressAllowBtn: "Zezwól",
    egressDenyBtn: "Zablokuj",
  },
};

const escMap: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v: unknown): string => String(v).replace(/[&<>"']/g, (c) => escMap[c] ?? c);
// Agents answer in markdown; render only bold, inline code and headings. Escaping runs first, so this adds no HTML injection path.
const inlineMd = (v: unknown): string => esc(v).replace(/^#{1,4} +(.+)$/gm, "<strong>$1</strong>").replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`\n]+)`/g, "<code>$1</code>");

interface CrewMemberRef {
  id: string;
  name: string;
  roleId: string;
  connectorId: string;
  status: string;
}

const ROLE_MENTIONS = ["operator", "builder", "auditor", "research", "design", "ops", "brief"] as const;

const ROLE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  operator: ["operator"],
  builder: ["builder"],
  auditor: ["auditor", "reviewer"],
  research: ["research", "researcher"],
  design: ["design", "designer", "ui"],
  ops: ["ops", "operator"],
  brief: ["brief", "operator"],
};

const ui = {
  tab: "workspaces" as ActiveTab,
  motion: "full" as MotionMode,
  connectors: [] as ConnectorSnapshot[],
  crewMembers: [] as CrewMemberRef[],
  presets: [] as ConnectorPreset[],
  selectedPreset: null as ConnectorPreset | null,
  sessions: [] as ChatSession[],
  activeSessionId: null as string | null,
  approvals: [] as ApprovalItem[],
  rules: [] as ApprovalRule[],
  secretsStatus: null as SecretsStatus | null,
  egressTargets: [] as EgressTarget[],
  pendingAttachments: [] as Array<{ id: string; name: string; mimeType: string; sizeBytes: number; content?: string }>,
  modelSearch: "",
  paletteOpen: false,
  errorBanner: null as string | null,
  eventSource: null as EventSource | null,
  surfacePref: "auto" as ChatSurfacePref,
  activeRoleTag: null as string | null,
};

function resolveChatSurface(connectorId: string, pref: ChatSurfacePref): ChatSurface {
  if (pref !== "auto") return pref;
  const id = connectorId.toLowerCase();
  if (id.includes("claude") || id.includes("anthropic")) return "editorial";
  if (id.includes("codex") || id.includes("agy") || id.includes("antigravity") || id.includes("opencode")) return "builder";
  if (id.includes("grok") || id.includes("openbot") || id.includes("xai")) return "stream";
  return "operator";
}

function lang(): Language {
  return document.documentElement.lang === "pl" ? "pl" : "en";
}

function tr(key: string): string {
  return chatDict[lang()][key] ?? key;
}

function el<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function activeSession(): ChatSession | null {
  return ui.sessions.find((s) => s.id === ui.activeSessionId) ?? null;
}

function statusLabel(state: string): string {
  if (state === "ready") return tr("statusReady");
  if (state === "connected_useless") return tr("statusUseless");
  if (state === "signed_out") return tr("statusSignedOut");
  if (state === "not_installed") return tr("statusMissing");
  if (state === "version_unsupported") return tr("statusUnsupported");
  return tr("statusError");
}

function setTab(next: ActiveTab): void {
  ui.tab = next;
  const ws = document.querySelector<HTMLElement>("main.shell");
  const chat = el("chatView");
  const app = el("approvalsView");
  const brain = el("brainView");
  ws?.classList.toggle("hidden", next !== "workspaces");
  chat?.classList.toggle("hidden", next !== "chat");
  app?.classList.toggle("hidden", next !== "approvals");
  brain?.classList.toggle("hidden", next !== "brain");
  el("navWorkspaces")?.classList.toggle("active", next === "workspaces");
  el("navChat")?.classList.toggle("active", next === "chat");
  el("navApprovals")?.classList.toggle("active", next === "approvals");
  el("navBrain")?.classList.toggle("active", next === "brain");
  if (next === "chat") void refreshChatData();
  if (next === "approvals") void refreshApprovals();
  if (next === "brain") el("navBrain")?.dispatchEvent(new Event("brain-tab-open"));
}

function cycleMotion(): void {
  ui.motion = ui.motion === "full" ? "reduced" : ui.motion === "reduced" ? "off" : "full";
  document.documentElement.dataset.motion = ui.motion;
  renderTopbarLabels();
}

function renderTopbarLabels(): void {
  const nw = el("navWorkspaces");
  const nc = el("navChat");
  const na = el("navApprovalsLabel");
  const mm = el("motionMode");
  if (nw) (nw.querySelector("span") ?? nw).textContent = tr("tabWorkspaces");
  if (nc) (nc.querySelector("span") ?? nc).textContent = tr("tabChat");
  if (na) na.textContent = tr("tabApprovals");
  if (mm) {
    mm.textContent =
      ui.motion === "full" ? tr("motionFull") : ui.motion === "reduced" ? tr("motionReduced") : tr("motionOff");
  }
  const badge = el("approvalsBadge");
  const pendingCount = ui.approvals.filter((a) => a.status === "pending").length;
  if (badge) {
    badge.textContent = String(pendingCount);
    badge.classList.toggle("hidden", pendingCount === 0);
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, data };
}

async function refreshConnectors(probe = false): Promise<void> {
  const res = await fetchJson<{ ok: boolean; connectors?: ConnectorSnapshot[] }>(
    `/api/connectors${probe ? "?probe=1" : ""}`,
  );
  if (res.ok && res.data.connectors) {
    ui.connectors = res.data.connectors;
  }
}

async function refreshSessions(): Promise<void> {
  const res = await fetchJson<{ ok: boolean; sessions?: ChatSession[] }>("/api/chat/sessions");
  if (res.ok && res.data.sessions) {
    ui.sessions = res.data.sessions;
    if (!ui.activeSessionId || !ui.sessions.some((s) => s.id === ui.activeSessionId)) {
      ui.activeSessionId = ui.sessions[0]?.id ?? null;
    }
  }
}

async function refreshEgress(): Promise<void> {
  const res = await fetchJson<{ ok: boolean; hosts?: EgressTarget[] }>("/api/egress/policy");
  if (res.ok && res.data.hosts) {
    ui.egressTargets = res.data.hosts;
  }
  renderEgress();
}

async function refreshApprovals(): Promise<void> {
  const res = await fetchJson<{ ok: boolean; approvals?: ApprovalItem[]; rules?: ApprovalRule[] }>("/api/approvals");
  if (res.ok) {
    ui.approvals = res.data.approvals ?? [];
    ui.rules = res.data.rules ?? [];
  }
  renderTopbarLabels();
  renderApprovals();
  await refreshEgress();
}

async function refreshSecretsStatus(): Promise<void> {
  const res = await fetchJson<{ ok: boolean; status?: SecretsStatus }>("/api/secrets");
  if (res.ok && res.data.status) {
    ui.secretsStatus = res.data.status;
  }
}

async function refreshCrewMembers(): Promise<void> {
  const res = await fetchJson<{ ok: boolean; crew?: { members?: CrewMemberRef[] } }>("/api/crew");
  if (res.ok && Array.isArray(res.data.crew?.members)) {
    ui.crewMembers = res.data.crew.members;
  }
}

async function refreshChatData(): Promise<void> {
  await Promise.all([
    refreshConnectors(false),
    refreshCrewMembers(),
    refreshSessions(),
    refreshApprovals(),
    refreshSecretsStatus(),
  ]);
  if (!ui.activeSessionId && ui.connectors.length > 0) {
    const primary = ui.connectors.find((c) => c.primary && c.enabled) ?? ui.connectors.find((c) => c.enabled);
    if (primary) {
      await createNewSession(primary.id);
      return;
    }
  }
  connectStream(ui.activeSessionId);
  renderChat();
}

function connectStream(sessionId: string | null): void {
  ui.eventSource?.close();
  ui.eventSource = null;
  if (!sessionId) return;

  const es = new EventSource(`/api/chat/sessions/${encodeURIComponent(sessionId)}/stream`);
  ui.eventSource = es;

  const updateFromServer = async () => {
    const res = await fetchJson<{ ok: boolean; session?: ChatSession }>(
      `/api/chat/sessions/${encodeURIComponent(sessionId)}`,
    );
    if (res.ok && res.data.session) {
      const idx = ui.sessions.findIndex((s) => s.id === sessionId);
      if (idx !== -1) ui.sessions[idx] = res.data.session;
      else ui.sessions.unshift(res.data.session);
      renderChat();
    }
  };

  es.addEventListener("snapshot", (ev) => {
    let payload: { session?: ChatSession };
    try {
      payload = JSON.parse((ev as MessageEvent).data) as { session?: ChatSession };
    } catch {
      return;
    }
    if (!payload?.session?.id) return;
    const idx = ui.sessions.findIndex((s) => s.id === payload.session!.id);
    if (idx !== -1) ui.sessions[idx] = payload.session;
    else ui.sessions.unshift(payload.session);
    renderChat();
  });

  for (const type of ["turn_start", "delta", "thinking", "tool_update", "queue_updated", "budget_reached", "system_error", "turn_end"]) {
    es.addEventListener(type, () => {
      void updateFromServer();
    });
  }

  for (const type of ["approval_pending", "approval_decided"]) {
    es.addEventListener(type, () => {
      void refreshApprovals();
      void updateFromServer();
    });
  }
}

async function createNewSession(connectorId?: string, room?: "lair" | "audience"): Promise<void> {
  const res = await fetchJson<{ ok: boolean; session?: ChatSession; error?: string; cause?: string }>("/api/chat/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...(connectorId ? { connectorId } : {}), ...(room ? { room } : {}) }),
  });
  if (res.ok && res.data.session) {
    ui.sessions.unshift(res.data.session);
    ui.activeSessionId = res.data.session.id;
    ui.errorBanner = null;
    connectStream(ui.activeSessionId);
    renderChat();
  } else {
    ui.errorBanner = res.data.cause ?? res.data.error ?? "Failed to create session.";
    renderChat();
  }
}

async function sendCurrentPrompt(): Promise<void> {
  const session = activeSession();
  const input = el<HTMLTextAreaElement>("chatInput");
  if (!input) return;
  if (!session) {
    ui.errorBanner = ui.connectors.some((c) => c.enabled)
      ? "No active chat session."
      : "No connector is currently enabled.";
    renderChat();
    return;
  }
  const raw = input.value.trim();
  if (!raw && ui.pendingAttachments.length === 0) return;

  // Handle slash & mention shortcuts (A-018)
  if (raw === "/new") {
    input.value = "";
    await createNewSession(session.connectorId);
    return;
  }
  if (raw === "/fork") {
    input.value = "";
    await forkCurrentSession();
    return;
  }
  if (raw === "/compact") {
    input.value = "";
    await runBudgetAction("compact");
    return;
  }
  if (raw === "/stop") {
    input.value = "";
    await stopActiveTurn();
    return;
  }
  if (raw === "/approvals") {
    input.value = "";
    setTab("approvals");
    return;
  }
  const rawMention = raw.match(/^@([a-z0-9._-]+)\s+(.+)$/i);
  let targetConnectorId: string | null = null;
  let content = raw;

  if (rawMention) {
    const handle = rawMention[1]!.toLowerCase();
    const body = rawMention[2]!;
    const matchedConnector = ui.connectors.find((c) => c.enabled && c.id.toLowerCase() === handle);
    if (matchedConnector) {
      targetConnectorId = matchedConnector.id;
      content = body;
      ui.activeRoleTag = null;
    } else {
      const candidateRoles = ROLE_ALIASES[handle] ?? [handle];
      const activeMember = ui.crewMembers.find(
        (m) =>
          m.status === "active" &&
          (candidateRoles.includes(m.roleId.toLowerCase()) || m.name.toLowerCase() === handle),
      );
      const isKnownRole = (ROLE_MENTIONS as readonly string[]).includes(handle) || Boolean(activeMember);
      if (isKnownRole) {
        const memberConnector = activeMember
          ? ui.connectors.find((c) => c.enabled && c.id === activeMember.connectorId)
          : undefined;
        const primaryConnector =
          ui.connectors.find((c) => c.primary && c.enabled) ?? ui.connectors.find((c) => c.enabled);
        targetConnectorId = memberConnector?.id ?? primaryConnector?.id ?? null;
        content = `[@${handle}] ${body}`;
        ui.activeRoleTag = `@${handle}`;
      }
    }
  } else {
    ui.activeRoleTag = null;
  }

  if (targetConnectorId && targetConnectorId !== session.connectorId) {
    await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connectorId: targetConnectorId }),
    });
    await refreshSessions();
  }
  const attachments = [...ui.pendingAttachments];
  ui.errorBanner = null;

  const res = await fetchJson<{ ok: boolean; error?: string; cause?: string; fix?: string }>(
    `/api/chat/sessions/${encodeURIComponent(session.id)}/turns`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content, ...(attachments.length ? { attachments } : {}) }),
    },
  );
  if (!res.ok) {
    ui.errorBanner = `${res.data.cause ?? res.data.error ?? "Failed to send."} ${res.data.fix ?? ""}`.trim();
    renderChat();
    return;
  }
  input.value = "";
  ui.pendingAttachments = [];
  await refreshSessions();
  renderChat();
}

async function stopActiveTurn(): Promise<void> {
  const session = activeSession();
  if (!session) return;
  await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}/stop`, { method: "POST" });
  await refreshSessions();
  renderChat();
}

async function forkCurrentSession(messageId?: string): Promise<void> {
  const session = activeSession();
  if (!session) return;
  const res = await fetchJson<{ ok: boolean; session?: ChatSession }>(
    `/api/chat/sessions/${encodeURIComponent(session.id)}/fork`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(messageId ? { messageId } : {}),
    },
  );
  if (res.ok && res.data.session) {
    ui.sessions.unshift(res.data.session);
    ui.activeSessionId = res.data.session.id;
    connectStream(ui.activeSessionId);
    renderChat();
  }
}

async function runBudgetAction(action: "keep_going" | "compact" | "new_session"): Promise<void> {
  const session = activeSession();
  if (!session) return;
  const res = await fetchJson<{ ok: boolean; session?: ChatSession }>(
    `/api/chat/sessions/${encodeURIComponent(session.id)}/budget`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    },
  );
  if (res.ok && res.data.session) {
    await refreshSessions();
    ui.activeSessionId = res.data.session.id;
    connectStream(ui.activeSessionId);
    renderChat();
  }
}

function renderChat(): void {
  renderTopbarLabels();
  const session = activeSession();

  // Secrets backend readiness / fallback warning (A-044)
  const secretsEl = el("secretsStatusBanner");
  if (secretsEl) {
    const st = ui.secretsStatus;
    secretsEl.classList.toggle("hidden", !st);
    if (st) {
      secretsEl.classList.toggle("secrets-fallback", st.fallback);
      secretsEl.classList.toggle("secrets-keyring", !st.fallback);
      const baseText = st.fallback ? tr("secretsFileFallback") : tr("secretsKeyringReady");
      const reasonText = st.fallback && st.reason ? ` (${st.reason})` : "";
      const repairedText = st.permissionsRepaired ? ` ${tr("secretsRepaired")}` : "";
      secretsEl.textContent = `${baseText}${reasonText}${repairedText}`;
    }
  }

  // Crew strip & pluggable connector controls (A-220)
  const crewHeadingEl = el("crewHeading");
  if (crewHeadingEl) crewHeadingEl.textContent = tr("crewHeading");
  const addConnectorBtn = el("addConnectorBtn");
  if (addConnectorBtn) addConnectorBtn.textContent = tr("addAgent");
  const probeBtn = el("probeConnectors");
  if (probeBtn) probeBtn.textContent = tr("probeAll");
  renderConnectorDialogLabels();

  const crewEl = el("crewStrip");
  if (crewEl) {
    crewEl.innerHTML = ui.connectors
      .map((c) => {
        const active = session?.connectorId === c.id && c.enabled;
        const primaryBadge = c.primary ? `<span class="primary-badge">${esc(tr("primaryBadge"))}</span>` : "";
        const statusText = c.enabled ? statusLabel(c.health.transportState) : tr("statusDisabled");
        const statusClass = c.enabled ? `status-${esc(c.health.transportState)}` : "status-disabled";
        const setPrimaryBtn =
          c.enabled && !c.primary
            ? `<button type="button" class="mini-btn" data-set-primary="${esc(c.id)}">${esc(tr("setPrimary"))}</button>`
            : "";
        const toggleBtn = `<button type="button" class="mini-btn" data-toggle-connector="${esc(c.id)}" data-next-enabled="${c.enabled ? "false" : "true"}">${esc(c.enabled ? tr("disable") : tr("enable"))}</button>`;
        const removeBtn = c.custom
          ? `<button type="button" class="mini-btn danger-btn" data-remove-connector="${esc(c.id)}">${esc(tr("removeAgent"))}</button>`
          : "";
        const safeAccent = /^#[0-9a-f]{3,8}$/i.test(c.crew.accent) ? c.crew.accent : "#5b6472";
        return `<div class="crew-card ${c.enabled ? "" : "crew-disabled"} ${c.primary ? "crew-primary" : ""}" data-connector-card="${esc(c.id)}" data-enabled="${c.enabled ? "true" : "false"}">
          <button type="button" class="crew-chip ${active ? "active" : ""}" data-crew="${esc(c.id)}" ${c.enabled ? "" : "disabled"} title="${esc(c.health.detail ?? "")}">
            <span class="crew-avatar" style="background:${esc(safeAccent)}">${esc(c.crew.monogram)}</span>
            <span class="crew-meta"><span class="crew-name-row"><strong>${esc(c.crew.name)}</strong>${primaryBadge}</span><small class="${statusClass}">${esc(statusText)}</small></span>
          </button>
          <div class="crew-actions">${setPrimaryBtn}${toggleBtn}${removeBtn}</div>
        </div>`;
      })
      .join("");
    crewEl.querySelectorAll<HTMLButtonElement>("[data-crew]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.crew!;
        const target = ui.connectors.find((c) => c.id === id);
        if (!target || !target.enabled) return;
        if (!session) {
          await createNewSession(id);
          return;
        }
        await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectorId: id }),
        });
        await refreshSessions();
        renderChat();
      };
    });
    crewEl.querySelectorAll<HTMLButtonElement>("[data-set-primary]").forEach((btn) => {
      btn.onclick = async () => {
        const connectorId = btn.dataset.setPrimary!;
        const res = await fetchJson<{ ok: boolean; error?: string; cause?: string }>("/api/connectors/primary", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectorId }),
        });
        if (!res.ok) {
          ui.errorBanner = res.data.cause ?? res.data.error ?? "Failed to set primary engine.";
        } else {
          ui.errorBanner = null;
        }
        await Promise.all([refreshConnectors(false), refreshSessions()]);
        renderChat();
      };
    });
    crewEl.querySelectorAll<HTMLButtonElement>("[data-toggle-connector]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.toggleConnector!;
        const enabled = btn.dataset.nextEnabled === "true";
        const res = await fetchJson<{ ok: boolean; error?: string; cause?: string }>(
          `/api/connectors/${encodeURIComponent(id)}/enabled`,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ enabled }),
          },
        );
        if (!res.ok) {
          ui.errorBanner = res.data.cause ?? res.data.error ?? "Failed to toggle agent.";
        } else {
          ui.errorBanner = null;
        }
        await Promise.all([refreshConnectors(false), refreshSessions()]);
        renderChat();
      };
    });
    crewEl.querySelectorAll<HTMLButtonElement>("[data-remove-connector]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.removeConnector!;
        const res = await fetchJson<{ ok: boolean; error?: string; cause?: string }>(
          `/api/connectors/custom/${encodeURIComponent(id)}`,
          { method: "DELETE" },
        );
        if (!res.ok) {
          ui.errorBanner = res.data.cause ?? res.data.error ?? "Failed to remove agent.";
        } else {
          ui.errorBanner = null;
        }
        await Promise.all([refreshConnectors(false), refreshSessions()]);
        renderChat();
      };
    });
  }

  // Session list
  const listEl = el("chatSessionList");
  if (listEl) {
    listEl.innerHTML = ui.sessions
      .map(
        (s) => `<button class="session-row ${s.id === ui.activeSessionId ? "active" : ""}" data-session="${esc(s.id)}">
          <span class="session-title">${esc(s.title)}</span>
          <small>${esc(s.connectorId)} · ${esc(s.room)}${s.activeTurnId ? " · ●" : ""}</small>
        </button>`,
      )
      .join("");
    listEl.querySelectorAll<HTMLButtonElement>("[data-session]").forEach((btn) => {
      btn.onclick = () => {
        ui.activeSessionId = btn.dataset.session ?? null;
        connectStream(ui.activeSessionId);
        renderChat();
      };
    });
  }

  // Room & Effort & Model picker (A-015)
  const roomSelect = el<HTMLSelectElement>("chatRoomSelect");
  if (roomSelect && session) {
    roomSelect.value = session.room;
  }
  const effortSelect = el<HTMLSelectElement>("chatEffortSelect");
  if (effortSelect && session) {
    effortSelect.value = session.effort;
  }
  const surfaceSelect = el<HTMLSelectElement>("chatSurfaceSelect");
  const surfaceLabel = el("chatSurfaceLabel");
  if (surfaceLabel) surfaceLabel.textContent = tr("surfaceLabel");
  if (surfaceSelect) {
    surfaceSelect.value = ui.surfacePref;
    const opts = surfaceSelect.options;
    if (opts[0]) opts[0].textContent = tr("surfaceAuto");
    if (opts[1]) opts[1].textContent = tr("surfaceEditorial");
    if (opts[2]) opts[2].textContent = tr("surfaceBuilder");
    if (opts[3]) opts[3].textContent = tr("surfaceStream");
  }
  const resolvedSurface = resolveChatSurface(session?.connectorId ?? "", ui.surfacePref);
  el("chatView")?.setAttribute("data-chat-surface", resolvedSurface);

  const pickerEl = el("chatModelPicker");
  if (pickerEl && session) {
    const q = ui.modelSearch.trim().toLowerCase();
    pickerEl.innerHTML = ui.connectors
      .filter((c) => c.enabled)
      .map((c) => {
        const models = c.models.filter(
          (m) => !q || m.label.toLowerCase().includes(q) || m.provider.toLowerCase().includes(q) || c.label.toLowerCase().includes(q),
        );
        if (models.length === 0) return "";
        const isCurrentConnector = c.id === session.connectorId;
        return `<details class="provider-group" ${isCurrentConnector || q ? "open" : ""}>
          <summary>${esc(c.label)} <small>(${models.length})</small></summary>
          <div class="provider-models">${models
            .map(
              (m) => `<button type="button" class="model-opt ${c.id === session.connectorId && m.id === session.modelId ? "active" : ""}" data-pick-conn="${esc(c.id)}" data-pick-model="${esc(m.id)}">
                <span>${esc(m.label)}</span>
                ${m.local ? `<small class="local-pill">${esc(tr("localBadge"))}</small>` : ""}
              </button>`,
            )
            .join("")}</div>
        </details>`;
      })
      .join("");
    pickerEl.querySelectorAll<HTMLButtonElement>("[data-pick-model]").forEach((btn) => {
      btn.onclick = async () => {
        const connectorId = btn.dataset.pickConn!;
        const modelId = btn.dataset.pickModel!;
        await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectorId, modelId }),
        });
        await refreshSessions();
        renderChat();
      };
    });
  }

  // Budget bar & Routing reason (A-015, A-017)
  const budgetEl = el("chatBudgetBar");
  const budgetBanner = el("chatBudgetBanner");
  const routeEl = el("chatRouteReason");
  if (session) {
    const remaining = Math.max(0, session.budget.maxTokens - session.budget.usedTokens);
    if (budgetEl) {
      budgetEl.textContent = `${tr("budgetLabel")}: ${remaining} / ${session.budget.maxTokens}`;
    }
    if (budgetBanner) {
      budgetBanner.classList.toggle("hidden", session.budget.status !== "reached");
    }
    const lastRoute = [...session.messages].reverse().find((m) => m.route)?.route;
    const roleSuffix = ui.activeRoleTag ? ` · ${ui.activeRoleTag}` : "";
    if (routeEl) {
      routeEl.textContent = lastRoute
        ? `${lastRoute.connectorId}/${lastRoute.modelId} · ${lastRoute.reason}${roleSuffix}`
        : `${session.connectorId}/${session.modelId}${roleSuffix}`;
    }
  }

  // Error banner
  const errEl = el("chatErrorBanner");
  if (errEl) {
    errEl.textContent = ui.errorBanner ?? "";
    errEl.classList.toggle("hidden", !ui.errorBanner);
  }

  // Messages feed (A-013, A-016, A-019, A-023)
  const feedEl = el("chatMessages");
  if (feedEl) {
    if (!session || session.messages.length === 0) {
      feedEl.innerHTML = `<div class="chat-empty"><div class="chat-empty-hero"><p class="chat-empty-title">${esc(tr("emptyChat"))}</p></div></div>`;
    } else {
      feedEl.innerHTML = session.messages
        .map((m) => {
          if (m.role === "system" && m.status === "error" && m.error) {
            const actionLabel =
              m.error.action === "switch_model"
                ? tr("switchModelAction")
                : m.error.action === "check_connector"
                  ? tr("checkConnectorAction")
                  : tr("retryAction");
            return `<article class="msg msg-error" data-msg-id="${esc(m.id)}">
              <div class="msg-error-head"><strong>${esc(m.error.code)}</strong></div>
              <p class="msg-error-cause">${esc(m.error.cause)}</p>
              <p class="msg-error-fix">${esc(m.error.fix)}</p>
              <button class="button secondary" data-err-action="${esc(m.error.action)}">${esc(actionLabel)}</button>
            </article>`;
          }

          const thinkingHtml = m.thinking
            ? `<details class="msg-detail"><summary>${esc(tr("thinking"))}</summary><pre>${esc(m.thinking)}</pre></details>`
            : "";

          const toolsHtml = m.toolCalls?.length
            ? `<div class="tool-list">${m.toolCalls
                .map(
                  (tc) => `<details class="msg-detail tool-row tool-${esc(tc.state)}">
                    <summary><span>${esc(tc.name)}</span><small>${esc(tc.state)}${tc.durationMs !== undefined ? ` · ${esc(String(tc.durationMs))}ms` : ""}</small></summary>
                    <pre>${esc(JSON.stringify(tc.error ? { error: tc.error } : tc.result ?? tc.args, null, 2))}</pre>
                  </details>`,
                )
                .join("")}</div>`
            : "";

          const attHtml = m.attachments?.length
            ? `<div class="att-chips">${m.attachments.map((a) => `<span class="att-chip">${esc(a.name)} (${esc(a.mimeType)})</span>`).join("")}</div>`
            : "";

          const streamingDiamonds =
            m.status === "streaming"
              ? `<span class="stream-diamonds" aria-label="Streaming"><i>◆</i><i>◆</i><i>◆</i></span>`
              : "";

          const actionsHtml =
            m.role === "assistant"
              ? `<div class="msg-actions">
                  <button data-msg-copy="${esc(m.id)}">${esc(tr("copy"))}</button>
                  <button data-msg-regen="${esc(m.id)}">${esc(tr("regenerate"))}</button>
                  <button data-msg-continue="${esc(m.id)}">${esc(tr("continue"))}</button>
                  <button data-msg-fork="${esc(m.id)}">${esc(tr("fork"))}</button>
                </div>`
              : m.role === "user"
                ? `<div class="msg-actions">
                    <button data-msg-edit="${esc(m.id)}">${esc(tr("edit"))}</button>
                    <button data-msg-fork="${esc(m.id)}">${esc(tr("fork"))}</button>
                  </div>`
                : "";

          return `<article class="msg msg-${esc(m.role)} msg-status-${esc(m.status)}" data-msg-id="${esc(m.id)}">
            <div class="msg-meta"><span>${esc(m.role.toUpperCase())}</span><small>${esc(m.status)}</small></div>
            ${attHtml}${thinkingHtml}${toolsHtml}
            <div class="msg-body">${inlineMd(m.content)}${streamingDiamonds}</div>
            ${actionsHtml}
          </article>`;
        })
        .join("");

      feedEl.querySelectorAll<HTMLButtonElement>("[data-msg-copy]").forEach((btn) => {
        btn.onclick = () => {
          const msg = session.messages.find((x) => x.id === btn.dataset.msgCopy);
          if (msg) {
            void navigator.clipboard?.writeText(msg.content);
            btn.textContent = tr("copied");
          }
        };
      });
      feedEl.querySelectorAll<HTMLButtonElement>("[data-msg-regen]").forEach((btn) => {
        btn.onclick = async () => {
          await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}/regenerate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ messageId: btn.dataset.msgRegen }),
          });
          await refreshSessions();
          renderChat();
        };
      });
      feedEl.querySelectorAll<HTMLButtonElement>("[data-msg-continue]").forEach((btn) => {
        btn.onclick = async () => {
          await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}/continue`, { method: "POST" });
          await refreshSessions();
          renderChat();
        };
      });
      feedEl.querySelectorAll<HTMLButtonElement>("[data-msg-fork]").forEach((btn) => {
        btn.onclick = () => void forkCurrentSession(btn.dataset.msgFork);
      });
      feedEl.querySelectorAll<HTMLButtonElement>("[data-msg-edit]").forEach((btn) => {
        btn.onclick = async () => {
          const msg = session.messages.find((x) => x.id === btn.dataset.msgEdit);
          if (!msg) return;
          const next = window.prompt(tr("edit"), msg.content);
          if (!next || !next.trim()) return;
          await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}/messages/${encodeURIComponent(msg.id)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content: next.trim(), rerun: true }),
          });
          await refreshSessions();
          renderChat();
        };
      });
      feedEl.querySelectorAll<HTMLButtonElement>("[data-err-action]").forEach((btn) => {
        btn.onclick = async () => {
          const act = btn.dataset.errAction;
          if (act === "check_connector") {
            await refreshConnectors(true);
            renderChat();
          } else if (act === "retry") {
            await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}/regenerate`, { method: "POST" });
            await refreshSessions();
            renderChat();
          } else {
            el("chatModelSearch")?.focus();
          }
        };
      });
    }
  }

  // Queue bar (A-012)
  const queueEl = el("chatQueueBar");
  if (queueEl) {
    const queue = session?.queue ?? [];
    queueEl.classList.toggle("hidden", queue.length === 0);
    queueEl.innerHTML = queue.length
      ? `<div class="queue-head">${esc(tr("queueHeading"))} (${queue.length})</div>` +
        queue
          .map(
            (q) => `<div class="queue-item">
              <span>${esc(q.content)}</span>
              <div>
                <button data-q-edit="${esc(q.id)}">${esc(tr("queueEdit"))}</button>
                <button data-q-del="${esc(q.id)}">${esc(tr("queueRemove"))}</button>
              </div>
            </div>`,
          )
          .join("")
      : "";
    queueEl.querySelectorAll<HTMLButtonElement>("[data-q-edit]").forEach((btn) => {
      btn.onclick = async () => {
        if (!session) return;
        const item = session.queue.find((q) => q.id === btn.dataset.qEdit);
        if (!item) return;
        const next = window.prompt(tr("queueEdit"), item.content);
        if (!next || !next.trim()) return;
        await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}/queue/${encodeURIComponent(item.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: next.trim() }),
        });
        await refreshSessions();
        renderChat();
      };
    });
    queueEl.querySelectorAll<HTMLButtonElement>("[data-q-del]").forEach((btn) => {
      btn.onclick = async () => {
        if (!session) return;
        await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}/queue/${encodeURIComponent(btn.dataset.qDel!)}`, {
          method: "DELETE",
        });
        await refreshSessions();
        renderChat();
      };
    });
  }

  // Pending attachments preview
  const attPreview = el("chatAttachmentsPreview");
  if (attPreview) {
    attPreview.classList.toggle("hidden", ui.pendingAttachments.length === 0);
    attPreview.innerHTML = ui.pendingAttachments
      .map(
        (a) => `<span class="att-chip">${esc(a.name)} (${esc(a.mimeType)}) <button type="button" data-att-del="${esc(a.id)}">×</button></span>`,
      )
      .join("");
    attPreview.querySelectorAll<HTMLButtonElement>("[data-att-del]").forEach((btn) => {
      btn.onclick = () => {
        ui.pendingAttachments = ui.pendingAttachments.filter((a) => a.id !== btn.dataset.attDel);
        renderChat();
      };
    });
  }

  // Send vs Stop button (A-012)
  const isStreaming = Boolean(session?.activeTurnId);
  el("chatStop")?.classList.toggle("hidden", !isStreaming);
  const sendBtn = el<HTMLButtonElement>("chatSend");
  if (sendBtn) sendBtn.textContent = isStreaming ? `${tr("send")} (+queue)` : tr("send");

  // Command palette (A-018) - dynamic @mentions from roles + enabled connectors
  const pal = el("chatCommandPalette");
  if (pal) {
    pal.classList.toggle("hidden", !ui.paletteOpen);
    const slashCmds = ["/new", "/fork", "/compact", "/stop", "/approvals"];
    const roleCmds = ROLE_MENTIONS.map((r) => `@${r}`);
    const connectorCmds = ui.connectors.filter((c) => c.enabled).map((c) => `@${c.id}`);
    const seen = new Set<string>();
    const allCmds = [...slashCmds, ...roleCmds, ...connectorCmds].filter((cmd) => {
      const k = cmd.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    pal.innerHTML = allCmds
      .map((cmd) => `<button type="button" data-cmd="${esc(cmd)}">${esc(cmd)}</button>`)
      .join("");
    pal.querySelectorAll<HTMLButtonElement>("[data-cmd]").forEach((btn) => {
      btn.onclick = () => {
        const cmd = btn.dataset.cmd!;
        const input = el<HTMLTextAreaElement>("chatInput");
        if (input) {
          input.value = cmd.startsWith("@") ? `${cmd} ` : cmd;
          input.focus();
        }
        ui.paletteOpen = false;
        renderChat();
        if (cmd.startsWith("/")) void sendCurrentPrompt();
      };
    });
  }
}

function renderConnectorDialogLabels(): void {
  const map: Array<[string, string]> = [
    ["connectorDialogEyebrow", "addAgentEyebrow"],
    ["connectorDialogTitle", "addAgentTitle"],
    ["connectorPresetsLabel", "dialogPresetsLabel"],
    ["connIdLabel", "fieldId"],
    ["connLabelLabel", "fieldLabel"],
    ["connKindLabel", "fieldKind"],
    ["connScopeLabel", "fieldScope"],
    ["connEndpointLabel", "fieldEndpoint"],
    ["connApiKeyEnvLabel", "fieldApiKeyEnv"],
    ["connBinaryLabel", "fieldBinary"],
    ["connArgsLabel", "fieldArgs"],
    ["connModelIdLabel", "fieldModelId"],
    ["cancelConnectorBtn", "cancel"],
    ["saveConnectorBtn", "save"],
  ];
  for (const [id, key] of map) {
    const node = el(id);
    if (node) node.textContent = tr(key);
  }
}

function applyPresetToForm(preset: ConnectorPreset): void {
  ui.selectedPreset = preset;
  const setVal = (id: string, val: string) => {
    const input = el<HTMLInputElement | HTMLSelectElement>(id);
    if (input) input.value = val;
  };
  setVal("connId", preset.id);
  setVal("connLabel", preset.label);
  setVal("connKind", preset.kind);
  setVal("connScope", preset.scope);
  setVal("connEndpoint", preset.endpoint ?? "");
  setVal("connApiKeyEnv", preset.apiKeyEnv ?? "");
  setVal("connBinary", preset.binary ?? "");
  setVal("connArgs", (preset.args ?? []).join(" "));
  setVal("connModelId", preset.models[0]?.id ?? "default");
  const presetsEl = el("connectorPresets");
  presetsEl?.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((b) => {
    b.classList.toggle("active", b.dataset.preset === preset.id);
  });
}

async function openConnectorDialog(): Promise<void> {
  const dialog = el<HTMLDialogElement>("connectorDialog");
  const form = el<HTMLFormElement>("connectorForm");
  const errEl = el("connectorDialogError");
  if (!dialog || !form) return;
  form.reset();
  ui.selectedPreset = null;
  if (errEl) errEl.textContent = "";
  renderConnectorDialogLabels();

  const res = await fetchJson<{ ok: boolean; presets?: ConnectorPreset[] }>("/api/connectors/presets");
  if (res.ok && Array.isArray(res.data.presets)) {
    ui.presets = res.data.presets;
  }
  const presetsEl = el("connectorPresets");
  if (presetsEl) {
    presetsEl.innerHTML = ui.presets
      .map(
        (p) =>
          `<button type="button" class="mini-btn preset-btn" data-preset="${esc(p.id)}" title="${esc(p.description)}">${esc(p.label)}</button>`,
      )
      .join("");
    presetsEl.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((btn) => {
      btn.onclick = () => {
        const found = ui.presets.find((p) => p.id === btn.dataset.preset);
        if (found) applyPresetToForm(found);
      };
    });
  }
  if (!dialog.open) dialog.showModal();
}

async function submitConnectorForm(e: Event): Promise<void> {
  e.preventDefault();
  const dialog = el<HTMLDialogElement>("connectorDialog");
  const errEl = el("connectorDialogError");
  const val = (id: string) => (el<HTMLInputElement | HTMLSelectElement>(id)?.value ?? "").trim();

  const id = val("connId");
  const label = val("connLabel");
  const kind = val("connKind") as "openai-http" | "generic-cli" | "webhook";
  const scope = val("connScope") as "local" | "cloud";
  const endpoint = val("connEndpoint");
  const apiKeyEnv = val("connApiKeyEnv");
  const binary = val("connBinary");
  const rawArgs = val("connArgs");
  const args = rawArgs ? rawArgs.split(/\s+/).filter(Boolean) : undefined;
  const modelId = val("connModelId");

  const presetMatches = ui.selectedPreset && ui.selectedPreset.id === id && ui.selectedPreset.models[0]?.id === modelId;
  const models: ConnectorModel[] = presetMatches && ui.selectedPreset
    ? ui.selectedPreset.models
    : [
        {
          id: modelId || `${id || "agent"}-default`,
          label: modelId || label || id || "Default",
          provider: label || id || "Custom",
          local: scope === "local",
          efforts: ["low", "medium", "high"],
        },
      ];

  const payload: Record<string, unknown> = {
    id,
    label,
    kind,
    scope,
    models,
    ...(endpoint ? { endpoint } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(binary ? { binary } : {}),
    ...(args ? { args } : {}),
    ...(ui.selectedPreset?.crew ? { crew: ui.selectedPreset.crew } : {}),
  };

  const res = await fetchJson<{ ok: boolean; error?: string; cause?: string }>("/api/connectors/custom", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    if (errEl) errEl.textContent = res.data.cause ?? res.data.error ?? tr("connectorSaveError");
    return;
  }
  if (errEl) errEl.textContent = "";
  dialog?.close();
  await Promise.all([refreshConnectors(false), refreshSessions()]);
  renderChat();
}

function renderApprovals(): void {
  const listEl = el("approvalsList");
  const rulesEl = el("approvalRulesList");
  if (listEl) {
    if (ui.approvals.length === 0) {
      listEl.innerHTML = `<p class="dialog-copy">${esc(tr("noApprovals"))}</p>`;
    } else {
      listEl.innerHTML = ui.approvals
        .map(
          (a) => `<article class="approval-card approval-${esc(a.status)}">
            <div class="approval-head"><strong>${esc(a.toolName)}</strong><small>${esc(a.connectorId)} · ${esc(a.status)}</small></div>
            <p>${esc(a.actionSummary)}</p>
            <pre>${esc(JSON.stringify(a.payload, null, 2))}</pre>
            ${
              a.status === "pending"
                ? `<div class="approval-actions">
                    <button class="button primary" data-app-act="approve" data-app-scope="once" data-app-id="${esc(a.id)}">${esc(tr("approveOnce"))}</button>
                    <button class="button secondary" data-app-act="approve" data-app-scope="always" data-app-id="${esc(a.id)}">${esc(tr("approveAlways"))}</button>
                    <button class="button secondary" data-app-edit="${esc(a.id)}">${esc(tr("editPayload"))}</button>
                    <button class="button secondary" data-app-act="send_back" data-app-id="${esc(a.id)}">${esc(tr("sendBack"))}</button>
                    <button class="button secondary" data-app-act="reject" data-app-id="${esc(a.id)}">${esc(tr("reject"))}</button>
                  </div>`
                : ""
            }
          </article>`,
        )
        .join("");

      listEl.querySelectorAll<HTMLButtonElement>("[data-app-act]").forEach((btn) => {
        btn.onclick = async () => {
          const id = btn.dataset.appId!;
          const action = btn.dataset.appAct!;
          const scope = btn.dataset.appScope ?? "once";
          await fetchJson(`/api/approvals/${encodeURIComponent(id)}/decide`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action, scope }),
          });
          await refreshApprovals();
        };
      });

      listEl.querySelectorAll<HTMLButtonElement>("[data-app-edit]").forEach((btn) => {
        btn.onclick = async () => {
          const id = btn.dataset.appEdit!;
          const item = ui.approvals.find((a) => a.id === id);
          if (!item) return;
          const raw = window.prompt(tr("editPayload"), JSON.stringify(item.payload, null, 2));
          if (raw === null) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            return;
          }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
          await fetchJson(`/api/approvals/${encodeURIComponent(id)}/decide`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "edit", scope: "once", editedPayload: parsed }),
          });
          await refreshApprovals();
        };
      });
    }
  }

  if (rulesEl) {
    if (ui.rules.length === 0) {
      rulesEl.innerHTML = `<p class="dialog-copy">${esc(tr("noRules"))}</p>`;
    } else {
      rulesEl.innerHTML = ui.rules
        .map(
          (r) => `<div class="rule-row">
            <span><strong>${esc(r.connectorId)}</strong> · ${esc(r.toolName)}</span>
            <button class="button secondary" data-rule-del="${esc(r.id)}">${esc(tr("revoke"))}</button>
          </div>`,
        )
        .join("");
      rulesEl.querySelectorAll<HTMLButtonElement>("[data-rule-del]").forEach((btn) => {
        btn.onclick = async () => {
          await fetchJson(`/api/approvals/rules/${encodeURIComponent(btn.dataset.ruleDel!)}`, { method: "DELETE" });
          await refreshApprovals();
        };
      });
    }
  }
}

function renderEgress(): void {
  const headingEl = el("egressHeading");
  const subEl = el("egressSub");
  const listEl = el("egressPolicyList");
  if (headingEl) headingEl.textContent = tr("egressHeading");
  if (subEl) subEl.textContent = tr("egressSub");
  if (!listEl) return;

  if (ui.egressTargets.length === 0) {
    listEl.innerHTML = `<p class="dialog-copy">${esc(tr("egressEmpty"))}</p>`;
    return;
  }

  listEl.innerHTML = ui.egressTargets
    .map(
      (target) => `<div class="rule-row egress-row">
        <div class="egress-meta">
          <strong>${esc(target.host)}</strong>
          <small>${esc(target.trigger)} · <span class="${target.enabled ? "status-ready" : "status-error"}">${esc(target.enabled ? tr("egressAllowed") : tr("egressDenied"))}</span></small>
        </div>
        <button type="button" class="button ${target.enabled ? "secondary" : "primary"}" data-egress-host="${esc(target.host)}" data-egress-trigger="${esc(target.trigger)}" data-egress-next="${target.enabled ? "false" : "true"}" aria-pressed="${target.enabled ? "true" : "false"}">${esc(target.enabled ? tr("egressDenyBtn") : tr("egressAllowBtn"))}</button>
      </div>`,
    )
    .join("");

  listEl.querySelectorAll<HTMLButtonElement>("[data-egress-host]").forEach((btn) => {
    btn.onclick = async () => {
      const host = btn.dataset.egressHost!;
      const trigger = btn.dataset.egressTrigger!;
      const enabled = btn.dataset.egressNext === "true";
      await fetchJson("/api/egress/policy", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host, trigger, enabled }),
      });
      await refreshEgress();
    };
  });
}

function wireChatUi(): void {
  document.documentElement.dataset.motion = ui.motion;
  el("navWorkspaces")?.addEventListener("click", () => setTab("workspaces"));
  el("navChat")?.addEventListener("click", () => setTab("chat"));
  el("navApprovals")?.addEventListener("click", () => setTab("approvals"));
  el("navBrain")?.addEventListener("click", () => setTab("brain"));
  el("motionMode")?.addEventListener("click", cycleMotion);
  el("language")?.addEventListener("click", () => {
    setTimeout(() => {
      renderTopbarLabels();
      if (ui.tab === "chat") renderChat();
      if (ui.tab === "approvals") {
        renderApprovals();
        renderEgress();
      }
    }, 0);
  });

  el("refreshEgress")?.addEventListener("click", () => void refreshEgress());

  el("probeConnectors")?.addEventListener("click", async () => {
    await refreshConnectors(true);
    renderChat();
  });
  el("addConnectorBtn")?.addEventListener("click", () => void openConnectorDialog());
  el("cancelConnectorBtn")?.addEventListener("click", () => el<HTMLDialogElement>("connectorDialog")?.close());
  el("closeConnectorDialog")?.addEventListener("click", () => el<HTMLDialogElement>("connectorDialog")?.close());
  el("connectorForm")?.addEventListener("submit", (e) => void submitConnectorForm(e));
  el("newChatSession")?.addEventListener("click", () => void createNewSession());
  el("chatSend")?.addEventListener("click", () => void sendCurrentPrompt());
  el("chatStop")?.addEventListener("click", () => void stopActiveTurn());

  el<HTMLSelectElement>("chatRoomSelect")?.addEventListener("change", async (e) => {
    const session = activeSession();
    if (!session) return;
    const room = (e.currentTarget as HTMLSelectElement).value;
    await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ room }),
    });
    await refreshSessions();
    renderChat();
  });

  el<HTMLSelectElement>("chatEffortSelect")?.addEventListener("change", async (e) => {
    const session = activeSession();
    if (!session) return;
    const effort = (e.currentTarget as HTMLSelectElement).value;
    await fetchJson(`/api/chat/sessions/${encodeURIComponent(session.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ effort }),
    });
    await refreshSessions();
    renderChat();
  });

  el<HTMLSelectElement>("chatSurfaceSelect")?.addEventListener("change", (e) => {
    const next = (e.currentTarget as HTMLSelectElement).value;
    if (next === "auto" || next === "editorial" || next === "builder" || next === "stream" || next === "operator") {
      ui.surfacePref = next;
      try {
        localStorage.setItem("caesar.chatSurface", next);
      } catch {
        // Ignore storage errors
      }
      renderChat();
    }
  });
  try {
    const savedSurface = localStorage.getItem("caesar.chatSurface");
    if (savedSurface === "auto" || savedSurface === "editorial" || savedSurface === "builder" || savedSurface === "stream" || savedSurface === "operator") {
      ui.surfacePref = savedSurface;
    }
  } catch {
    // Ignore storage errors
  }

  el<HTMLInputElement>("chatModelSearch")?.addEventListener("input", (e) => {
    ui.modelSearch = (e.currentTarget as HTMLInputElement).value;
    renderChat();
  });

  el<HTMLTextAreaElement>("chatInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendCurrentPrompt();
    }
  });

  el("chatCommandBtn")?.addEventListener("click", () => {
    ui.paletteOpen = !ui.paletteOpen;
    renderChat();
  });

  const queueFiles = (files: FileList | null | undefined) => {
    if (!files || files.length === 0) return;
    for (const f of Array.from(files)) {
      ui.pendingAttachments.push({
        id: crypto.randomUUID(),
        name: f.name || "pasted-file",
        mimeType: f.type || "application/octet-stream",
        sizeBytes: f.size,
      });
    }
    renderChat();
  };

  el<HTMLInputElement>("chatFileInput")?.addEventListener("change", (e) => {
    queueFiles((e.currentTarget as HTMLInputElement).files);
    (e.currentTarget as HTMLInputElement).value = "";
  });

  const chatInput = el<HTMLTextAreaElement>("chatInput");
  chatInput?.addEventListener("paste", (e) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      queueFiles(files);
    }
  });
  chatInput?.addEventListener("dragover", (e) => {
    e.preventDefault();
  });
  chatInput?.addEventListener("drop", (e) => {
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      queueFiles(files);
    }
  });

  el("budgetKeepGoing")?.addEventListener("click", () => void runBudgetAction("keep_going"));
  el("budgetCompact")?.addEventListener("click", () => void runBudgetAction("compact"));
  el("budgetNewSession")?.addEventListener("click", () => void runBudgetAction("new_session"));

  renderTopbarLabels();
  void refreshApprovals();
}

wireChatUi();
