type ChibiLang = "en" | "pl";
export type ChibiMood = "idle" | "working" | "waiting" | "success" | "error";

interface OperationsSummaryLike {
  waitingCount?: number;
  work?: {
    running?: unknown[];
  };
  crew?: Array<{ status?: string }>;
  spend?: {
    alert?: "ok" | "warning" | "exceeded";
  };
}

interface TourStop {
  targetId: string;
  title: Record<ChibiLang, string>;
  body: Record<ChibiLang, string>;
}

export const CHIBI_STORAGE_KEY = "caesar.chibi";
export const CHIBI_SEEN_TABS_KEY = "caesar.seenTabs";

const TRACKED_TAB_IDS = [
  "navWorkspaces",
  "navChat",
  "navOperations",
  "navBrain",
  "navUpdater",
  "navDesk",
] as const;

type TrackedTabId = (typeof TRACKED_TAB_IDS)[number];

const TAB_FIRST_VISIT_HINTS: Record<TrackedTabId, Record<ChibiLang, string>> = {
  navWorkspaces: {
    en: "Workspaces: arrange widgets, apps, and layouts per device.",
    pl: "Obszary robocze: układaj widżety, aplikacje i widoki dla każdego urządzenia.",
  },
  navChat: {
    en: "Chat & Agents: talk to any connected agent or swap roles anytime.",
    pl: "Czat i Agenci: rozmawiaj z dowolnym agentem i przełączaj role w każdej chwili.",
  },
  navOperations: {
    en: "Operations: live view of waiting approvals, work board, crew, and AI spend.",
    pl: "Operacje: podgląd na żywo oczekujących decyzji, zadań, załogi i kosztów AI.",
  },
  navBrain: {
    en: "Brain: shared notes and agent proposals waiting for your review.",
    pl: "Brain: wspólne notatki i propozycje agentów czekające na Twoją decyzję.",
  },
  navUpdater: {
    en: "Updates: check releases and verify local CAESAR runtime health.",
    pl: "Aktualizacje: sprawdzaj wydania i kondycję lokalnego środowiska CAESAR.",
  },
  navDesk: {
    en: "Desk: Business ops, Skill Vault, Automations, MCP servers, and Diff Review.",
    pl: "Biurko: Business, Skill Vault, Automatyzacje, serwery MCP i przegląd diffów.",
  },
};

const IDLE_TIPS: Record<ChibiLang, readonly string[]> = {
  en: [
    "Tip: Press Ctrl+K for the Command Palette to jump anywhere fast.",
    "Tip: Swap, disable, or add any agent anytime in Chat & Agents.",
    "Tip: Open Operations for Waiting approvals, Board/Missions, Crew & AI Spend.",
    "Tip: Skill Vault uses zero auto-load so skills load only on demand.",
  ],
  pl: [
    "Wskazówka: Naciśnij Ctrl+K, aby otworzyć Paletę Poleceń i szybko przeskoczyć.",
    "Wskazówka: W Czat i Agenci możesz w każdej chwili zmienić lub wyłączyć dowolnego agenta.",
    "Wskazówka: Otwórz Operacje, aby zobaczyć oczekujące decyzje, zadania, załogę i koszty AI.",
    "Wskazówka: Skill Vault działa bez auto-ładowania — skille ładują się tylko na żądanie.",
  ],
};

const TOUR_STOPS: readonly TourStop[] = [
  {
    targetId: "navWorkspaces",
    title: { en: "Workspaces", pl: "Obszary robocze" },
    body: {
      en: "Shape dashboards and responsive layouts for desktop, tablet, or phone.",
      pl: "Układaj pulpity i widoki dopasowane do komputera, tabletu i telefonu.",
    },
  },
  {
    targetId: "navChat",
    title: { en: "Chat & Agents", pl: "Czat i Agenci" },
    body: {
      en: "Chat with any agent or bot, assign roles, and switch models cleanly.",
      pl: "Rozmawiaj z dowolnym agentem lub botem, nadawaj role i przełączaj modele.",
    },
  },
  {
    targetId: "navOperations",
    title: { en: "Operations", pl: "Operacje" },
    body: {
      en: "Track your Waiting Inbox, Board/Missions, active Crew, and AI Spend in one place.",
      pl: "Kontroluj skrzynkę oczekujących, Tablicę/Misje, Załogę i Koszty AI w jednym miejscu.",
    },
  },
  {
    targetId: "navBrain",
    title: { en: "Shared Brain", pl: "Wspólny Brain" },
    body: {
      en: "Review agent proposals with diffs before anything changes your owner notes.",
      pl: "Przeglądaj propozycje agentów z diffem, zanim cokolwiek zmieni Twoje notatki.",
    },
  },
  {
    targetId: "navDesk",
    title: { en: "Desk & Ctrl+K", pl: "Biurko i Ctrl+K" },
    body: {
      en: "Manage Business, Skill Vault, Automations, MCP, and Diff Review. Press Ctrl+K anytime to jump fast.",
      pl: "Zarządzaj Business, Skill Vault, Automatyzacjami, MCP i Diff Review. Użyj Ctrl+K, aby szybko skakać.",
    },
  },
];

const UI_TEXT: Record<ChibiLang, Record<string, string>> = {
  en: {
    companionLabel: "Chibi Caesar companion",
    minimize: "Minimize Chibi Caesar",
    expand: "Show Chibi Caesar",
    tourBtn: "Tour",
    tourStep: "Step {x}/{n}",
    tourNext: "Next",
    tourFinish: "Finish",
    tourSkip: "Skip",
    moodIdle: "READY",
    moodWorking: "ACTIVE",
    moodWaiting: "WAITING",
    moodSuccess: "DONE",
    moodError: "ALERT",
    workingOne: "1 active run in progress. Click to open Operations.",
    workingMany: "{n} active runs in progress. Click to open Operations.",
    waitingOne: "1 item waiting for your decision. Click to review.",
    waitingMany: "{n} items waiting for your decision. Click to review.",
    errorBudget: "Monthly AI spend budget exceeded. Click to open Operations.",
    errorCustom: "Attention needed: {detail}. Click to inspect.",
    successRun: "All active runs completed cleanly. 0 items waiting.",
  },
  pl: {
    companionLabel: "Towarzysz Chibi Caesar",
    minimize: "Zwiń Chibi Caesar",
    expand: "Pokaż Chibi Caesar",
    tourBtn: "Oprowadź",
    tourStep: "Krok {x}/{n}",
    tourNext: "Dalej",
    tourFinish: "Zakończ",
    tourSkip: "Pomiń",
    moodIdle: "GOTOWY",
    moodWorking: "PRACA",
    moodWaiting: "CZEKA",
    moodSuccess: "GOTOWE",
    moodError: "ALERT",
    workingOne: "1 aktywne zadanie w toku. Kliknij, aby otworzyć Operacje.",
    workingMany: "{n} aktywne zadania w toku. Kliknij, aby otworzyć Operacje.",
    waitingOne: "1 pozycja czeka na Twoją decyzję. Kliknij, aby sprawdzić.",
    waitingMany: "{n} pozycji czeka na Twoją decyzję. Kliknij, aby sprawdzić.",
    errorBudget: "Przekroczono miesięczny budżet AI. Kliknij, aby otworzyć Operacje.",
    errorCustom: "Wymagana uwaga: {detail}. Kliknij, aby sprawdzić.",
    successRun: "Wszystkie zadania zakończone pomyślnie. 0 oczekujących.",
  },
};

function readLang(): ChibiLang {
  return typeof document !== "undefined" && document.documentElement.lang === "pl" ? "pl" : "en";
}

function tr(key: string): string {
  const l = readLang();
  return UI_TEXT[l][key] ?? UI_TEXT.en[key] ?? key;
}

function readMinimized(): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      const stored = localStorage.getItem(CHIBI_STORAGE_KEY);
      if (stored === "minimized") return true;
      if (stored === "open") return false;
    }
    return true;
  } catch {
    return true;
  }
}

function writeMinimized(minimized: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CHIBI_STORAGE_KEY, minimized ? "minimized" : "open");
    }
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function readSeenTabs(): Set<string> {
  try {
    if (typeof localStorage === "undefined") return new Set();
    const raw = localStorage.getItem(CHIBI_SEEN_TABS_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

function writeSeenTabs(seen: Set<string>): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CHIBI_SEEN_TABS_KEY, JSON.stringify(Array.from(seen)));
    }
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

/** Static, zero-curve pixel-geometric Chibi Caesar warrior-ape SVG with angular laurel crown. */
const CHIBI_CAESAR_SVG = `<svg class="chibi-svg" viewBox="0 0 64 64" width="52" height="52" aria-hidden="true" shape-rendering="crispEdges">
  <polygon class="chibi-laurel" points="10,16 18,12 16,20 10,20" fill="#E2C16E"/>
  <polygon class="chibi-laurel" points="16,10 26,8 22,16 16,16" fill="#E2C16E"/>
  <polygon class="chibi-laurel" points="54,16 46,12 48,20 54,20" fill="#E2C16E"/>
  <polygon class="chibi-laurel" points="48,10 38,8 42,16 48,16" fill="#E2C16E"/>
  <rect class="chibi-laurel" x="26" y="7" width="12" height="5" fill="#E2C16E"/>
  <polygon class="chibi-crest" points="28,3 36,3 34,8 30,8" fill="#FF7655"/>
  <rect class="chibi-ear" x="9" y="24" width="7" height="12" fill="#202E38"/>
  <rect class="chibi-ear" x="48" y="24" width="7" height="12" fill="#202E38"/>
  <polygon class="chibi-head" points="16,16 48,16 50,24 50,42 44,48 20,48 14,42 14,24" fill="#18232B"/>
  <polygon class="chibi-brow" points="16,18 48,18 46,24 18,24" fill="#202E38"/>
  <rect class="chibi-visor" x="18" y="24" width="28" height="8" fill="#4ADCE4"/>
  <rect x="22" y="26" width="6" height="4" fill="#11181F"/>
  <rect x="36" y="26" width="6" height="4" fill="#11181F"/>
  <rect class="chibi-visor-glint" x="23" y="27" width="2" height="2" fill="#F3F4EF"/>
  <rect class="chibi-visor-glint" x="37" y="27" width="2" height="2" fill="#F3F4EF"/>
  <polygon class="chibi-muzzle" points="20,34 44,34 42,45 22,45" fill="#2B3B47"/>
  <rect x="28" y="36" width="3" height="2" fill="#11181F"/>
  <rect x="33" y="36" width="3" height="2" fill="#11181F"/>
  <rect class="chibi-mouth" x="25" y="41" width="14" height="2" fill="#E2C16E"/>
  <polygon class="chibi-mantle" points="14,48 50,48 54,60 10,60" fill="#202E38"/>
  <polygon class="chibi-trim" points="20,48 44,48 39,56 25,56" fill="#FF7655"/>
  <rect class="chibi-clasp" x="29" y="50" width="6" height="6" fill="#E2C16E"/>
</svg>`;

export function computeChibiState(summary: OperationsSummaryLike | null, customError: string): {
  mood: ChibiMood;
  activeCount: number;
  waitingCount: number;
  budgetExceeded: boolean;
} {
  const waitingCount = typeof summary?.waitingCount === "number" && summary.waitingCount > 0 ? summary.waitingCount : 0;
  const runningWork = Array.isArray(summary?.work?.running) ? summary.work.running.length : 0;
  const workingCrew = Array.isArray(summary?.crew)
    ? summary.crew.filter((member) => member?.status === "working").length
    : 0;
  const activeCount = Math.max(runningWork, workingCrew);
  const budgetExceeded = summary?.spend?.alert === "exceeded";

  if (customError || budgetExceeded) {
    return { mood: "error", activeCount, waitingCount, budgetExceeded };
  }
  if (waitingCount > 0) {
    return { mood: "waiting", activeCount, waitingCount, budgetExceeded };
  }
  if (activeCount > 0) {
    return { mood: "working", activeCount, waitingCount, budgetExceeded };
  }
  return { mood: "idle", activeCount: 0, waitingCount: 0, budgetExceeded: false };
}

export function wireChibiCaesar(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById("chibiCaesar")) return;

  let minimized = readMinimized();
  let tipIndex = 0;
  let lastSummary: OperationsSummaryLike | null = null;
  let customError = "";
  let wasWorking = false;
  let successUntil = 0;
  let successTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;
  let eventSource: EventSource | null = null;

  let tourIndex: number | null = null;
  let highlightedEl: HTMLElement | null = null;

  const seenTabs = readSeenTabs();
  let tabHintId: TrackedTabId | null = null;
  let tabHintTimer: ReturnType<typeof setTimeout> | null = null;

  // Build root container cleanly with DOM APIs (XSS-safe).
  const root = document.createElement("aside");
  root.id = "chibiCaesar";
  root.className = "chibi-caesar";
  root.setAttribute("data-mood", "idle");
  root.setAttribute("aria-label", tr("companionLabel"));

  const bubble = document.createElement("div");
  bubble.id = "chibiBubble";
  bubble.className = "chibi-bubble";
  bubble.setAttribute("role", "status");
  bubble.setAttribute("aria-live", "polite");

  const bubbleTop = document.createElement("div");
  bubbleTop.className = "chibi-bubble-top";

  const statusBadge = document.createElement("span");
  statusBadge.id = "chibiMoodBadge";
  statusBadge.className = "chibi-mood-badge";

  const bubbleMeta = document.createElement("span");
  bubbleMeta.id = "chibiMeta";
  bubbleMeta.className = "chibi-meta";

  bubbleTop.append(statusBadge, bubbleMeta);

  const bubbleText = document.createElement("p");
  bubbleText.id = "chibiMessage";
  bubbleText.className = "chibi-message";

  const bubbleActions = document.createElement("div");
  bubbleActions.id = "chibiActions";
  bubbleActions.className = "chibi-actions";

  const tourStartBtn = document.createElement("button");
  tourStartBtn.type = "button";
  tourStartBtn.id = "chibiTourStart";
  tourStartBtn.className = "chibi-action-btn";

  const tourNextBtn = document.createElement("button");
  tourNextBtn.type = "button";
  tourNextBtn.id = "chibiTourNext";
  tourNextBtn.className = "chibi-action-btn chibi-action-primary hidden";

  const tourSkipBtn = document.createElement("button");
  tourSkipBtn.type = "button";
  tourSkipBtn.id = "chibiTourSkip";
  tourSkipBtn.className = "chibi-action-btn hidden";

  bubbleActions.append(tourStartBtn, tourNextBtn, tourSkipBtn);
  bubble.append(bubbleTop, bubbleText, bubbleActions);

  const dock = document.createElement("div");
  dock.className = "chibi-dock";

  const avatarBtn = document.createElement("button");
  avatarBtn.type = "button";
  avatarBtn.id = "chibiAvatar";
  avatarBtn.className = "chibi-avatar-btn";
  avatarBtn.innerHTML = CHIBI_CAESAR_SVG;

  const badgeCount = document.createElement("span");
  badgeCount.id = "chibiCountBadge";
  badgeCount.className = "chibi-count-badge hidden";
  avatarBtn.appendChild(badgeCount);

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.id = "chibiToggle";
  toggleBtn.className = "chibi-toggle-btn";
  toggleBtn.setAttribute("aria-pressed", String(minimized));

  dock.append(avatarBtn, toggleBtn);
  root.append(bubble, dock);
  document.body.appendChild(root);

  function clearTourHighlight(): void {
    if (highlightedEl) {
      highlightedEl.classList.remove("chibi-tour-highlight");
      highlightedEl = null;
    }
  }

  function applyTourHighlight(index: number): void {
    clearTourHighlight();
    const stop = TOUR_STOPS[index];
    if (!stop) return;
    const target = document.getElementById(stop.targetId);
    if (target) {
      target.classList.add("chibi-tour-highlight");
      highlightedEl = target;
      if (typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  }

  function stopTour(): void {
    tourIndex = null;
    clearTourHighlight();
    render();
  }

  function startTour(): void {
    if (minimized) {
      minimized = false;
      writeMinimized(false);
    }
    clearTabHint();
    tourIndex = 0;
    applyTourHighlight(0);
    render();
  }

  function advanceTour(): void {
    if (tourIndex === null) return;
    const next = tourIndex + 1;
    if (next >= TOUR_STOPS.length) {
      stopTour();
      return;
    }
    tourIndex = next;
    applyTourHighlight(next);
    render();
  }

  function clearTabHint(): void {
    if (tabHintTimer) {
      clearTimeout(tabHintTimer);
      tabHintTimer = null;
    }
    tabHintId = null;
  }

  function showFirstVisitHint(tabId: TrackedTabId): void {
    if (seenTabs.has(tabId)) return;
    seenTabs.add(tabId);
    writeSeenTabs(seenTabs);
    if (minimized || tourIndex !== null) return;

    clearTabHint();
    tabHintId = tabId;
    render();
    tabHintTimer = setTimeout(() => {
      tabHintId = null;
      tabHintTimer = null;
      render();
    }, 8000);
  }

  function openOperations(focusWaiting: boolean): void {
    const navOps = document.getElementById("navOperations");
    navOps?.click();
    if (focusWaiting) {
      setTimeout(() => {
        const waitingBar = document.getElementById("opsWaitingBar");
        if (waitingBar && typeof waitingBar.scrollIntoView === "function") {
          waitingBar.scrollIntoView({ block: "nearest" });
        }
      }, 60);
    }
  }

  function currentMoodData(): { mood: ChibiMood; activeCount: number; waitingCount: number; budgetExceeded: boolean } {
    const computed = computeChibiState(lastSummary, customError);
    if (computed.mood === "idle" && Date.now() < successUntil) {
      return { ...computed, mood: "success" };
    }
    return computed;
  }

  function render(): void {
    const l = readLang();
    const { mood, activeCount, waitingCount, budgetExceeded } = currentMoodData();

    root.setAttribute("data-mood", mood);
    root.classList.toggle("chibi-minimized", minimized);
    root.setAttribute("aria-label", tr("companionLabel"));

    bubble.classList.toggle("hidden", minimized);
    toggleBtn.setAttribute("aria-pressed", String(minimized));
    toggleBtn.setAttribute("aria-label", minimized ? tr("expand") : tr("minimize"));
    toggleBtn.title = minimized ? tr("expand") : tr("minimize");
    toggleBtn.textContent = minimized ? "+" : "—";

    const badgeNumber = waitingCount > 0 ? waitingCount : activeCount > 0 ? activeCount : 0;
    if (badgeNumber > 0) {
      badgeCount.textContent = String(badgeNumber);
      badgeCount.classList.remove("hidden");
    } else {
      badgeCount.textContent = "";
      badgeCount.classList.add("hidden");
    }

    const moodLabels: Record<ChibiMood, string> = {
      idle: tr("moodIdle"),
      working: tr("moodWorking"),
      waiting: tr("moodWaiting"),
      success: tr("moodSuccess"),
      error: tr("moodError"),
    };
    statusBadge.textContent = moodLabels[mood];

    if (tourIndex !== null && TOUR_STOPS[tourIndex]) {
      const stop = TOUR_STOPS[tourIndex]!;
      const stepLabel = tr("tourStep")
        .replace("{x}", String(tourIndex + 1))
        .replace("{n}", String(TOUR_STOPS.length));
      bubbleMeta.textContent = `${stepLabel} · ${stop.title[l]}`;
      bubbleText.textContent = stop.body[l];

      tourStartBtn.classList.add("hidden");
      tourNextBtn.classList.remove("hidden");
      tourSkipBtn.classList.remove("hidden");
      tourNextBtn.textContent = tourIndex === TOUR_STOPS.length - 1 ? tr("tourFinish") : tr("tourNext");
      tourSkipBtn.textContent = tr("tourSkip");
      avatarBtn.title = stop.title[l];
      return;
    }

    tourStartBtn.classList.remove("hidden");
    tourStartBtn.textContent = tr("tourBtn");
    tourNextBtn.classList.add("hidden");
    tourSkipBtn.classList.add("hidden");
    bubbleMeta.textContent = "";

    if (tabHintId && TAB_FIRST_VISIT_HINTS[tabHintId]) {
      bubbleText.textContent = TAB_FIRST_VISIT_HINTS[tabHintId][l];
      avatarBtn.title = TAB_FIRST_VISIT_HINTS[tabHintId][l];
      return;
    }

    let message = "";
    if (mood === "error") {
      message = customError
        ? tr("errorCustom").replace("{detail}", customError)
        : budgetExceeded
          ? tr("errorBudget")
          : tr("errorCustom").replace("{detail}", "error");
    } else if (mood === "waiting") {
      message = waitingCount === 1
        ? tr("waitingOne")
        : tr("waitingMany").replace("{n}", String(waitingCount));
    } else if (mood === "working") {
      message = activeCount === 1
        ? tr("workingOne")
        : tr("workingMany").replace("{n}", String(activeCount));
    } else if (mood === "success") {
      message = tr("successRun");
    } else {
      const tips = IDLE_TIPS[l];
      message = tips[tipIndex % tips.length] ?? tips[0]!;
    }

    bubbleText.textContent = message;
    avatarBtn.title = message;
  }

  function applySummary(next: OperationsSummaryLike): void {
    const nextComputed = computeChibiState(next, customError);
    if (wasWorking && nextComputed.mood === "idle" && nextComputed.waitingCount === 0) {
      successUntil = Date.now() + 4500;
      if (successTimer) clearTimeout(successTimer);
      successTimer = setTimeout(() => {
        successUntil = 0;
        successTimer = null;
        render();
      }, 4600);
    }
    wasWorking = nextComputed.activeCount > 0;
    lastSummary = next;
    render();
  }

  async function fetchSummarySnapshot(): Promise<void> {
    try {
      const res = await fetch("/api/operations/summary");
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; summary?: OperationsSummaryLike };
      if (data.ok && data.summary) {
        applySummary(data.summary);
      }
    } catch {
      // Non-blocking: keep companion alive in idle state if backend is temporarily unreachable.
    }
  }

  function disconnectEvents(): void {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (fallbackTimer) {
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
    if (successTimer) {
      clearTimeout(successTimer);
      successTimer = null;
    }
    clearTabHint();
    clearTourHighlight();
  }

  function startFallbackPolling(): void {
    if (fallbackTimer) return;
    fallbackTimer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void fetchSummarySnapshot();
    }, 15000);
  }

  function connectEvents(): void {
    if (typeof EventSource === "undefined") {
      void fetchSummarySnapshot();
      startFallbackPolling();
      return;
    }
    try {
      const es = new EventSource("/api/operations/events");
      eventSource = es;
      es.addEventListener("summary", (event) => {
        try {
          const parsed = JSON.parse((event as MessageEvent).data) as OperationsSummaryLike;
          applySummary(parsed);
        } catch {
          // Ignore malformed SSE payload.
        }
      });
      es.onerror = () => {
        if (eventSource) {
          eventSource.close();
          eventSource = null;
        }
        void fetchSummarySnapshot();
        startFallbackPolling();
      };
    } catch {
      void fetchSummarySnapshot();
      startFallbackPolling();
    }
  }

  // Event bindings
  avatarBtn.addEventListener("click", () => {
    if (minimized) {
      minimized = false;
      writeMinimized(false);
      render();
      return;
    }
    if (tourIndex !== null) {
      advanceTour();
      return;
    }
    clearTabHint();
    const { mood } = currentMoodData();
    if (mood === "waiting") {
      openOperations(true);
    } else if (mood === "working") {
      openOperations(false);
    } else if (mood === "error") {
      customError = "";
      openOperations(false);
      render();
    } else {
      tipIndex = (tipIndex + 1) % IDLE_TIPS.en.length;
      render();
    }
  });

  toggleBtn.addEventListener("click", () => {
    minimized = !minimized;
    writeMinimized(minimized);
    if (minimized) {
      clearTabHint();
      if (tourIndex !== null) {
        tourIndex = null;
        clearTourHighlight();
      }
    }
    render();
  });

  tourStartBtn.addEventListener("click", startTour);
  tourNextBtn.addEventListener("click", advanceTour);
  tourSkipBtn.addEventListener("click", stopTour);

  for (const tabId of TRACKED_TAB_IDS) {
    document.getElementById(tabId)?.addEventListener("click", () => {
      showFirstVisitHint(tabId);
    });
  }

  window.addEventListener("caesar:error", (event) => {
    const detail = (event as CustomEvent<{ message?: string }>).detail?.message;
    customError = typeof detail === "string" && detail.trim() ? detail.trim().slice(0, 120) : "error";
    render();
  });

  document.getElementById("language")?.addEventListener("click", () => {
    setTimeout(render, 0);
  });

  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => render());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang", "data-theme", "data-motion"] });
  }

  window.addEventListener("pagehide", disconnectEvents);
  window.addEventListener("beforeunload", disconnectEvents);

  render();
  void fetchSummarySnapshot();
  connectEvents();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => wireChibiCaesar());
  } else {
    wireChibiCaesar();
  }
}
