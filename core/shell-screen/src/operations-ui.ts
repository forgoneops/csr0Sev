type Lang = "en" | "pl";

type WaitingItemKind = "approval" | "brain_proposal" | "mission_approval" | "mail_confirm";

interface WaitingItem {
  id: string;
  kind: WaitingItemKind;
  title: string;
  detail: string;
  source: string;
  createdAt: string;
  actionPath?: string;
}

type WorkItemKind = "mission" | "order";
type WorkItemStatus = "queued" | "running" | "review" | "done";

interface WorkItem {
  id: string;
  kind: WorkItemKind;
  title: string;
  status: WorkItemStatus;
  owner: string;
  progress?: number;
  updatedAt: string;
}

type CrewMemberStatus = "working" | "idle" | "waiting" | "disabled";

interface CrewStatusItem {
  id: string;
  name: string;
  role: string;
  enabled: boolean;
  primary: boolean;
  status: CrewMemberStatus;
  activeWork?: string;
}

interface ConnectorSpendSummary {
  connectorId: string;
  tokens: number;
  costUsd: number;
  calls: number;
}

type SpendAlertLevel = "ok" | "warning" | "exceeded";

interface SpendSummary {
  todayUsd: number;
  weekUsd: number;
  monthUsd: number;
  todayPln: number;
  monthPln: number;
  plnRate: number;
  monthlyBudgetUsd: number | null;
  budgetUsedPercent: number | null;
  alert: SpendAlertLevel;
  byConnector: ConnectorSpendSummary[];
}

interface OperationsSummary {
  generatedAt: string;
  waitingCount: number;
  waiting: WaitingItem[];
  work: {
    queued: WorkItem[];
    running: WorkItem[];
    review: WorkItem[];
    done: WorkItem[];
  };
  crew: CrewStatusItem[];
  spend: SpendSummary;
}

type WorkFilter = "all" | "mission" | "order";

const dict: Record<Lang, Record<string, string>> = {
  en: {
    navOperations: "Operations",
    eyebrow: "CAESAR OPERATIONS",
    title: "Operations",
    lede: "Live status of waiting approvals, AI spend, board work, missions, and crew.",
    refresh: "Refresh",
    liveConnected: "Live",
    liveFallback: "Snapshot",
    waitingTitle: "Waiting for You",
    waitingClear: "All clear · 0 items waiting",
    waitingCountOne: "1 item waiting",
    waitingCountMany: "{n} items waiting",
    approve: "Approve",
    open: "Open",
    spendHeading: "AI SPEND",
    today: "Today",
    month: "Month",
    budgetLabel: "Monthly budget (USD)",
    budgetPlaceholder: "e.g. 50",
    budgetSave: "Save budget",
    budgetClear: "Clear",
    budgetNone: "No budget set",
    budgetUsed: "{pct}% of ${budget}",
    alertOk: "OK",
    alertWarning: "WARNING",
    alertExceeded: "EXCEEDED",
    budgetSaved: "Monthly budget saved.",
    budgetCleared: "Monthly budget cleared.",
    budgetInvalid: "Enter a positive USD amount.",
    budgetError: "Could not update monthly budget.",
    byConnectorEmpty: "No recorded connector spend this month.",
    workHeading: "BOARD & MISSIONS",
    filterAll: "All",
    filterMissions: "Missions",
    filterOrders: "Orders",
    colQueued: "Queued",
    colRunning: "Running",
    colReview: "Review",
    colDone: "Done",
    laneEmpty: "No items",
    crewHeading: "CREW & ACTIVE RUNS",
    crewEmpty: "No connectors or crew configured.",
    primaryBadge: "Primary",
    statusWorking: "Working",
    statusIdle: "Idle",
    statusWaiting: "Waiting",
    statusDisabled: "Disabled",
    kindMission: "Mission",
    kindOrder: "Order",
    kindApproval: "Approval",
    kindProposal: "Brain proposal",
    kindMissionApproval: "Mission approval",
    kindMailConfirm: "Mail confirm",
    loadError: "Could not load operations summary.",
    actionDone: "Action completed.",
    actionError: "Could not complete action.",
  },
  pl: {
    navOperations: "Operacje",
    eyebrow: "OPERACJE CEZARA",
    title: "Operacje",
    lede: "Podgląd na żywo: oczekujące decyzje, koszty AI, zlecenia, misje i załoga.",
    refresh: "Odśwież",
    liveConnected: "Na żywo",
    liveFallback: "Migawka",
    waitingTitle: "Czeka na Ciebie",
    waitingClear: "Wszystko czyste · 0 pozycji",
    waitingCountOne: "1 pozycja czeka",
    waitingCountMany: "{n} pozycji czeka",
    approve: "Zatwierdź",
    open: "Otwórz",
    spendHeading: "KOSZTY AI",
    today: "Dziś",
    month: "Miesiąc",
    budgetLabel: "Budżet miesięczny (USD)",
    budgetPlaceholder: "np. 50",
    budgetSave: "Zapisz budżet",
    budgetClear: "Wyczyść",
    budgetNone: "Brak limitu",
    budgetUsed: "{pct}% z ${budget}",
    alertOk: "OK",
    alertWarning: "OSTRZEŻENIE",
    alertExceeded: "PRZEKROCZONY",
    budgetSaved: "Zapisano budżet miesięczny.",
    budgetCleared: "Wyczyszczono budżet miesięczny.",
    budgetInvalid: "Podaj dodatnią kwotę w USD.",
    budgetError: "Nie udało się zapisać budżetu.",
    byConnectorEmpty: "Brak zarejestrowanych kosztów w tym miesiącu.",
    workHeading: "TABLICA I MISJE",
    filterAll: "Wszystkie",
    filterMissions: "Misje",
    filterOrders: "Zlecenia",
    colQueued: "W kolejce",
    colRunning: "W toku",
    colReview: "Przegląd",
    colDone: "Gotowe",
    laneEmpty: "Brak pozycji",
    crewHeading: "ZAŁOGA I AKTYWNE PRZEBIEGI",
    crewEmpty: "Brak skonfigurowanych konektorów i załogi.",
    primaryBadge: "Główny",
    statusWorking: "Pracuje",
    statusIdle: "Gotowy",
    statusWaiting: "Czeka",
    statusDisabled: "Wyłączony",
    kindMission: "Misja",
    kindOrder: "Zlecenie",
    kindApproval: "Zatwierdzenie",
    kindProposal: "Propozycja Brain",
    kindMissionApproval: "Plan misji",
    kindMailConfirm: "Potwierdzenie poczty",
    loadError: "Nie udało się pobrać podsumowania operacji.",
    actionDone: "Wykonano akcję.",
    actionError: "Nie udało się wykonać akcji.",
  },
};

const escMap: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v: unknown): string => String(v ?? "").replace(/[&<>"']/g, (c) => escMap[c] ?? c);

function lang(): Lang {
  return document.documentElement.lang === "pl" ? "pl" : "en";
}

function tr(key: string): string {
  return dict[lang()][key] ?? dict.en[key] ?? key;
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function fmtUsd(value: number): string {
  return `$${Number.isFinite(value) ? value.toFixed(2) : "0.00"}`;
}

function fmtPln(value: number): string {
  return `${Number.isFinite(value) ? value.toFixed(2) : "0.00"} PLN`;
}

const state = {
  active: false,
  filter: "all" as WorkFilter,
  summary: null as OperationsSummary | null,
  eventSource: null as EventSource | null,
  live: false,
  budgetFeedback: "",
  errorBanner: "",
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, data };
}

function disconnectEvents(): void {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  state.live = false;
}

async function fetchSummaryFallback(): Promise<void> {
  try {
    const res = await fetchJson<{ ok: boolean; summary?: OperationsSummary }>("/api/operations/summary");
    if (res.ok && res.data.summary) {
      state.summary = res.data.summary;
      state.errorBanner = "";
      renderAll();
    } else {
      state.errorBanner = tr("loadError");
      renderAll();
    }
  } catch {
    state.errorBanner = tr("loadError");
    renderAll();
  }
}

function connectEvents(): void {
  disconnectEvents();
  if (!state.active) return;

  if (typeof EventSource === "undefined") {
    void fetchSummaryFallback();
    return;
  }

  try {
    const es = new EventSource("/api/operations/events");
    state.eventSource = es;

    es.addEventListener("summary", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as OperationsSummary;
        state.summary = parsed;
        state.live = true;
        state.errorBanner = "";
        renderAll();
      } catch {
        // Ignore malformed SSE payload
      }
    });

    es.onerror = () => {
      if (!state.active) {
        disconnectEvents();
        return;
      }
      state.live = false;
      disconnectEvents();
      void fetchSummaryFallback();
    };
  } catch {
    void fetchSummaryFallback();
  }
}

function renderStaticLabels(): void {
  const nav = byId("navOperations");
  if (nav) (nav.querySelector("span") ?? nav).textContent = tr("navOperations");

  const map: Array<[string, string]> = [
    ["opsEyebrow", "eyebrow"],
    ["opsTitle", "title"],
    ["opsLede", "lede"],
    ["opsRefreshBtn", "refresh"],
    ["opsWorkHeading", "workHeading"],
    ["opsFilterAll", "filterAll"],
    ["opsFilterMissions", "filterMissions"],
    ["opsFilterOrders", "filterOrders"],
    ["opsCrewHeading", "crewHeading"],
  ];
  for (const [id, key] of map) {
    const node = byId(id);
    if (node) node.textContent = tr(key);
  }

  const liveBadge = byId("opsLiveBadge");
  if (liveBadge) {
    liveBadge.textContent = state.live ? tr("liveConnected") : tr("liveFallback");
    liveBadge.dataset.live = state.live ? "true" : "false";
  }

  const errEl = byId("opsErrorBanner");
  if (errEl) {
    errEl.textContent = state.errorBanner;
    errEl.classList.toggle("hidden", !state.errorBanner);
  }
}

function waitingKindLabel(kind: WaitingItemKind): string {
  if (kind === "approval") return tr("kindApproval");
  if (kind === "brain_proposal") return tr("kindProposal");
  if (kind === "mission_approval") return tr("kindMissionApproval");
  return tr("kindMailConfirm");
}

function jumpToWaitingItem(kind: WaitingItemKind): void {
  if (kind === "approval") {
    byId("navApprovals")?.click();
  } else if (kind === "brain_proposal") {
    byId("navBrain")?.click();
  } else if (kind === "mission_approval") {
    byId("navDesk")?.click();
    byId("deskTabMissions")?.click();
  } else {
    byId("navDesk")?.click();
    byId("deskTabIntegrations")?.click();
  }
}

async function approveWaitingItem(item: WaitingItem): Promise<void> {
  if (!item.actionPath) {
    jumpToWaitingItem(item.kind);
    return;
  }
  const init: RequestInit =
    item.kind === "approval"
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "approve", scope: "once" }),
        }
      : { method: "POST" };

  try {
    const res = await fetchJson<{ ok?: boolean }>(item.actionPath, init);
    if (res.ok) {
      state.errorBanner = "";
      await fetchSummaryFallback();
    } else {
      state.errorBanner = tr("actionError");
      renderStaticLabels();
    }
  } catch {
    state.errorBanner = tr("actionError");
    renderStaticLabels();
  }
}

function renderWaitingBar(): void {
  const bar = byId("opsWaitingBar");
  if (!bar) return;

  const waiting = state.summary?.waiting ?? [];
  const count = state.summary?.waitingCount ?? waiting.length;
  bar.dataset.collapsed = count === 0 ? "true" : "false";
  window.dispatchEvent(new CustomEvent("caesar:waiting-count", { detail: { count } }));

  if (count === 0) {
    bar.innerHTML = `<div class="ops-waiting-collapsed">
      <strong>${esc(tr("waitingTitle"))}</strong>
      <span class="op-sub">${esc(tr("waitingClear"))}</span>
    </div>`;
    return;
  }

  const countText =
    count === 1 ? tr("waitingCountOne") : tr("waitingCountMany").replace("{n}", String(count));

  bar.innerHTML = `
    <div class="ops-waiting-head">
      <strong>${esc(tr("waitingTitle"))}</strong>
      <span class="op-pill ops-pill-warn">${esc(countText)}</span>
    </div>
    <div class="ops-waiting-list">
      ${waiting
        .map(
          (item, idx) => `<div class="ops-waiting-item" data-waiting-id="${esc(item.id)}">
            <div class="ops-waiting-main">
              <span class="op-pill">${esc(waitingKindLabel(item.kind))}</span>
              <strong>${esc(item.title)}</strong>
              <span class="op-sub">${esc(item.source)} · ${esc(item.detail)}</span>
            </div>
            <div class="ops-waiting-actions">
              <button type="button" class="button secondary" data-ops-jump="${idx}">${esc(tr("open"))}</button>
              ${item.actionPath ? `<button type="button" class="button primary" data-ops-approve="${idx}">${esc(tr("approve"))}</button>` : ""}
            </div>
          </div>`,
        )
        .join("")}
    </div>
  `;

  bar.querySelectorAll<HTMLButtonElement>("[data-ops-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = waiting[Number(btn.dataset.opsJump)];
      if (item) jumpToWaitingItem(item.kind);
    });
  });

  bar.querySelectorAll<HTMLButtonElement>("[data-ops-approve]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = waiting[Number(btn.dataset.opsApprove)];
      if (item) void approveWaitingItem(item);
    });
  });
}

function renderSpendBar(): void {
  const bar = byId("opsSpendBar");
  if (!bar) return;

  const spend = state.summary?.spend;
  const todayUsd = spend?.todayUsd ?? 0;
  const todayPln = spend?.todayPln ?? 0;
  const monthUsd = spend?.monthUsd ?? 0;
  const monthPln = spend?.monthPln ?? 0;
  const budgetUsd = spend?.monthlyBudgetUsd ?? null;
  const usedPct = spend?.budgetUsedPercent ?? null;
  const alert: SpendAlertLevel = spend?.alert ?? "ok";
  const connectors = spend?.byConnector ?? [];

  const alertText =
    alert === "exceeded" ? tr("alertExceeded") : alert === "warning" ? tr("alertWarning") : tr("alertOk");
  const budgetSummary =
    budgetUsd !== null && usedPct !== null
      ? tr("budgetUsed").replace("{pct}", String(Math.round(usedPct))).replace("{budget}", budgetUsd.toFixed(2))
      : tr("budgetNone");
  const barWidth = usedPct !== null ? Math.min(100, Math.max(0, Math.round(usedPct))) : 0;

  bar.innerHTML = `
    <div class="ops-spend-top">
      <div class="ops-spend-metrics">
        <div class="ops-metric">
          <span class="op-sub">${esc(tr("spendHeading"))} · ${esc(tr("today"))}</span>
          <strong id="opsSpendToday">${esc(fmtUsd(todayUsd))} <small>${esc(fmtPln(todayPln))}</small></strong>
        </div>
        <div class="ops-metric">
          <span class="op-sub">${esc(tr("month"))}</span>
          <strong id="opsSpendMonth">${esc(fmtUsd(monthUsd))} <small>${esc(fmtPln(monthPln))}</small></strong>
        </div>
        <div class="ops-metric">
          <span class="op-sub">${esc(budgetSummary)}</span>
          <div class="ops-budget-status">
            <span class="op-pill ops-alert-${esc(alert)}" id="opsSpendAlert" data-alert="${esc(alert)}">${esc(alertText)}</span>
            ${
              budgetUsd !== null
                ? `<div class="ops-progress-track" aria-hidden="true"><div class="ops-progress-fill ops-alert-${esc(alert)}" style="width:${barWidth}%"></div></div>`
                : ""
            }
          </div>
        </div>
      </div>
      <form id="opsBudgetForm" class="ops-budget-form">
        <label class="ops-budget-field">
          <span class="op-sub">${esc(tr("budgetLabel"))}</span>
          <input class="text-input" id="opsBudgetInput" type="number" step="0.01" min="0.01" placeholder="${esc(tr("budgetPlaceholder"))}" value="${budgetUsd !== null ? esc(String(budgetUsd)) : ""}">
        </label>
        <div class="ops-budget-buttons">
          <button type="submit" class="button primary" id="opsBudgetSave">${esc(tr("budgetSave"))}</button>
          <button type="button" class="button secondary" id="opsBudgetClear">${esc(tr("budgetClear"))}</button>
        </div>
      </form>
    </div>
    ${state.budgetFeedback ? `<div class="op-sub ops-budget-feedback" id="opsBudgetFeedback" role="status" aria-live="polite">${esc(state.budgetFeedback)}</div>` : ""}
    <div class="ops-spend-connectors" id="opsSpendConnectors">
      ${
        connectors.length > 0
          ? connectors
              .map(
                (c) => `<span class="op-pill">${esc(c.connectorId)}: ${esc(fmtUsd(c.costUsd))} (${esc(c.calls)})</span>`,
              )
              .join("")
          : `<span class="op-sub">${esc(tr("byConnectorEmpty"))}</span>`
      }
    </div>
  `;

  const form = byId<HTMLFormElement>("opsBudgetForm");
  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = byId<HTMLInputElement>("opsBudgetInput");
    const raw = input?.value.trim() ?? "";
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
      state.budgetFeedback = tr("budgetInvalid");
      renderSpendBar();
      return;
    }
    await updateBudget(parsed);
  });

  byId("opsBudgetClear")?.addEventListener("click", () => {
    void updateBudget(null);
  });
}

async function updateBudget(monthlyBudgetUsd: number | null): Promise<void> {
  try {
    const res = await fetchJson<{ ok?: boolean; summary?: SpendSummary }>("/api/operations/spend/budget", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ monthlyBudgetUsd }),
    });
    if (res.ok) {
      if (state.summary && res.data.summary) {
        state.summary.spend = res.data.summary;
      }
      state.budgetFeedback = monthlyBudgetUsd === null ? tr("budgetCleared") : tr("budgetSaved");
      await fetchSummaryFallback();
    } else {
      state.budgetFeedback = tr("budgetError");
      renderSpendBar();
    }
  } catch {
    state.budgetFeedback = tr("budgetError");
    renderSpendBar();
  }
}

function renderWorkGrid(): void {
  const grid = byId("opsWorkGrid");
  if (!grid) return;

  byId("opsFilterAll")?.classList.toggle("active", state.filter === "all");
  byId("opsFilterMissions")?.classList.toggle("active", state.filter === "mission");
  byId("opsFilterOrders")?.classList.toggle("active", state.filter === "order");

  const buckets = state.summary?.work ?? { queued: [], running: [], review: [], done: [] };
  const cols: Array<{ key: WorkItemStatus; label: string; items: WorkItem[] }> = [
    { key: "queued", label: tr("colQueued"), items: buckets.queued },
    { key: "running", label: tr("colRunning"), items: buckets.running },
    { key: "review", label: tr("colReview"), items: buckets.review },
    { key: "done", label: tr("colDone"), items: buckets.done },
  ];

  grid.innerHTML = cols
    .map((col) => {
      const filtered =
        state.filter === "all" ? col.items : col.items.filter((item) => item.kind === state.filter);
      return `<div class="ops-lane" data-ops-lane="${esc(col.key)}">
        <div class="ops-lane-head">
          <span>${esc(col.label)}</span>
          <span class="op-pill">${filtered.length}</span>
        </div>
        <div class="ops-lane-items">
          ${
            filtered.length === 0
              ? `<div class="op-sub ops-lane-empty">${esc(tr("laneEmpty"))}</div>`
              : filtered
                  .map(
                    (item) => `<article class="ops-work-card" data-work-id="${esc(item.id)}" data-work-kind="${esc(item.kind)}">
                      <div class="ops-work-top">
                        <span class="op-pill">${esc(item.kind === "mission" ? tr("kindMission") : tr("kindOrder"))}</span>
                        ${item.progress !== undefined ? `<span class="op-sub">${esc(item.progress)}%</span>` : ""}
                      </div>
                      <strong>${esc(item.title)}</strong>
                      <span class="op-sub">${esc(item.owner)}</span>
                    </article>`,
                  )
                  .join("")
          }
        </div>
      </div>`;
    })
    .join("");
}

function crewStatusLabel(status: CrewMemberStatus): string {
  if (status === "working") return tr("statusWorking");
  if (status === "waiting") return tr("statusWaiting");
  if (status === "disabled") return tr("statusDisabled");
  return tr("statusIdle");
}

function renderCrewList(): void {
  const list = byId("opsCrewList");
  if (!list) return;

  const crew = state.summary?.crew ?? [];
  if (crew.length === 0) {
    list.innerHTML = `<div class="op-sub">${esc(tr("crewEmpty"))}</div>`;
    return;
  }

  list.innerHTML = crew
    .map(
      (member) => `<article class="ops-crew-card" data-crew-id="${esc(member.id)}" data-crew-status="${esc(member.status)}">
        <div class="ops-crew-head">
          <strong>${esc(member.name)}</strong>
          <div class="ops-crew-badges">
            ${member.primary ? `<span class="op-pill ops-pill-primary">${esc(tr("primaryBadge"))}</span>` : ""}
            <span class="op-pill ops-status-${esc(member.status)}">${esc(crewStatusLabel(member.status))}</span>
          </div>
        </div>
        <div class="op-sub">${esc(member.role)}${member.activeWork ? ` · ${esc(member.activeWork)}` : ""}</div>
      </article>`,
    )
    .join("");
}

function renderAll(): void {
  renderStaticLabels();
  renderWaitingBar();
  renderSpendBar();
  renderWorkGrid();
  renderCrewList();
}

export function wireOperationsUi(): void {
  const nav = byId("navOperations");
  const view = byId("operationsView");
  if (!nav || !view) return;

  const openOperations = () => {
    ["main.shell", "#chatView", "#approvalsView", "#brainView", "#updaterView", "#deskView"].forEach((sel) =>
      document.querySelector(sel)?.classList.add("hidden"),
    );
    view.classList.remove("hidden");
    document.querySelectorAll(".shell-nav .nav-tab").forEach((el) => el.classList.remove("active"));
    nav.classList.add("active");
    state.active = true;
    renderAll();
    void fetchSummaryFallback();
    connectEvents();
  };

  const closeOperations = () => {
    state.active = false;
    view.classList.add("hidden");
    nav.classList.remove("active");
    disconnectEvents();
  };

  nav.addEventListener("click", openOperations);
  ["navWorkspaces", "navChat", "navApprovals", "navBrain", "navUpdater", "navDesk"].forEach((id) => {
    byId(id)?.addEventListener("click", closeOperations);
  });

  byId("opsRefreshBtn")?.addEventListener("click", () => {
    void fetchSummaryFallback();
  });

  byId("opsFilterAll")?.addEventListener("click", () => {
    state.filter = "all";
    renderWorkGrid();
  });
  byId("opsFilterMissions")?.addEventListener("click", () => {
    state.filter = "mission";
    renderWorkGrid();
  });
  byId("opsFilterOrders")?.addEventListener("click", () => {
    state.filter = "order";
    renderWorkGrid();
  });

  byId("language")?.addEventListener("click", () => {
    queueMicrotask(() => renderAll());
  });

  window.addEventListener("pagehide", disconnectEvents);
  window.addEventListener("beforeunload", disconnectEvents);

  renderStaticLabels();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => wireOperationsUi());
  } else {
    wireOperationsUi();
  }
}
