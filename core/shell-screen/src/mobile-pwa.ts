type MobileLang = "en" | "pl";

interface SpeechRecognitionResultLike {
  readonly isFinal?: boolean;
  readonly 0?: { readonly transcript?: string };
}

interface SpeechRecognitionEventLike {
  readonly results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  readonly error?: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

interface MobileWindow extends Window {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

export const ALERTS_STORAGE_KEY = "caesar.alerts";

const MOBILE_TEXT: Record<MobileLang, Record<string, string>> = {
  en: {
    navLabel: "Mobile navigation",
    workspaces: "Workspaces",
    chat: "Chat",
    operations: "Operations",
    brain: "Brain",
    desk: "Desk",
    voice: "Voice",
    listening: "Listening…",
    voiceUnsupported: "Voice dictation is not supported in this browser or webview.",
    voiceError: "Voice dictation stopped: ",
    alertsOff: "Alerts: Off",
    alertsOn: "Alerts: On",
    alertsUnsupported: "Notifications are not supported in this browser.",
    alertsDenied: "Notifications are blocked in browser settings.",
    notifyBodyOne: "1 item waiting for your review.",
    notifyBodyMany: "{n} items waiting for your review.",
  },
  pl: {
    navLabel: "Nawigacja mobilna",
    workspaces: "Obszary",
    chat: "Czat",
    operations: "Operacje",
    brain: "Brain",
    desk: "Biurko",
    voice: "Głos",
    listening: "Słucham…",
    voiceUnsupported: "Dyktowanie głosowe nie jest obsługiwane w tej przeglądarce ani widoku aplikacji.",
    voiceError: "Dyktowanie głosowe przerwane: ",
    alertsOff: "Alerty: Wył.",
    alertsOn: "Alerty: Wł.",
    alertsUnsupported: "Powiadomienia nie są obsługiwane w tej przeglądarce.",
    alertsDenied: "Powiadomienia są zablokowane w ustawieniach przeglądarki.",
    notifyBodyOne: "1 pozycja czeka na Twoją decyzję.",
    notifyBodyMany: "{n} pozycji czeka na Twoją decyzję.",
  },
};

const BOTTOM_TABS = [
  {
    targetId: "navWorkspaces",
    labelKey: "workspaces",
    icon: `<svg class="mobile-nav-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="1.5" width="5.5" height="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="9" y="1.5" width="5.5" height="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="1.5" y="9" width="5.5" height="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="9" y="9" width="5.5" height="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`,
  },
  {
    targetId: "navChat",
    labelKey: "chat",
    icon: `<svg class="mobile-nav-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2 2.5h12v8.5H6.5L3 14v-3H2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="miter"/></svg>`,
  },
  {
    targetId: "navOperations",
    labelKey: "operations",
    icon: `<svg class="mobile-nav-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 9.5h3l2-5 3 7 2-3.5h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="miter"/></svg>`,
  },
  {
    targetId: "navBrain",
    labelKey: "brain",
    icon: `<svg class="mobile-nav-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><polygon points="8,1.5 14,5 14,11 8,14.5 2,11 2,5" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="7" y="7" width="2" height="2" fill="currentColor"/></svg>`,
  },
  {
    targetId: "navDesk",
    labelKey: "desk",
    icon: `<svg class="mobile-nav-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="2" y="3" width="12" height="10" fill="none" stroke="currentColor" stroke-width="1.5"/><line x1="2" y1="7" x2="14" y2="7" stroke="currentColor" stroke-width="1.5"/></svg>`,
  },
] as const;

const ALL_TOP_NAV_IDS = [
  "navWorkspaces",
  "navChat",
  "navApprovals",
  "navBrain",
  "navUpdater",
  "navDesk",
  "navOperations",
] as const;

function getLang(): MobileLang {
  return typeof document !== "undefined" && document.documentElement.lang === "pl" ? "pl" : "en";
}

function t(key: string): string {
  const lang = getLang();
  return MOBILE_TEXT[lang][key] ?? MOBILE_TEXT.en[key] ?? key;
}

function prefersReducedMotion(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return true;
  const mode = document.documentElement.dataset.motion;
  if (mode === "reduced" || mode === "off") return true;
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function readAlertsStored(): boolean {
  try {
    return window.localStorage.getItem(ALERTS_STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

function writeAlertsStored(enabled: boolean): void {
  try {
    window.localStorage.setItem(ALERTS_STORAGE_KEY, enabled ? "on" : "off");
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function isAlertsActive(): boolean {
  if (!readAlertsStored()) return false;
  if (typeof Notification === "undefined") return false;
  return Notification.permission === "granted";
}

function initMobilePwa(): void {
  if (typeof document === "undefined" || typeof window === "undefined") return;

  // ── 1. Thumb-Zone Bottom Tab Bar (#mobileBottomNav) ────────────────────────
  let bottomNav = document.getElementById("mobileBottomNav") as HTMLElement | null;
  if (!bottomNav) {
    bottomNav = document.createElement("nav");
    bottomNav.id = "mobileBottomNav";
    bottomNav.className = "mobile-bottom-nav";
    bottomNav.setAttribute("aria-label", t("navLabel"));

    for (const tab of BOTTOM_TABS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mobile-nav-btn";
      btn.dataset.target = tab.targetId;
      btn.dataset.labelKey = tab.labelKey;
      btn.innerHTML = `${tab.icon}<span class="mobile-nav-label">${t(tab.labelKey)}</span>`;
      btn.addEventListener("click", () => {
        const topBtn = document.getElementById(tab.targetId) as HTMLButtonElement | null;
        topBtn?.click();
        window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
        syncBottomNavActive();
      });
      bottomNav.appendChild(btn);
    }

    document.body.appendChild(bottomNav);
  }

  const syncBottomNavActive = (): void => {
    if (!bottomNav) return;
    bottomNav.querySelectorAll<HTMLButtonElement>(".mobile-nav-btn").forEach((btn) => {
      const targetId = btn.dataset.target ?? "";
      const topBtn = targetId ? document.getElementById(targetId) : null;
      const active = Boolean(topBtn?.classList.contains("active"));
      btn.classList.toggle("active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
  };

  const syncBottomNavLabels = (): void => {
    if (!bottomNav) return;
    bottomNav.setAttribute("aria-label", t("navLabel"));
    bottomNav.querySelectorAll<HTMLButtonElement>(".mobile-nav-btn").forEach((btn) => {
      const key = btn.dataset.labelKey ?? "";
      const labelEl = btn.querySelector<HTMLElement>(".mobile-nav-label");
      if (key && labelEl) labelEl.textContent = t(key);
    });
  };

  const navClassObserver = new MutationObserver(() => syncBottomNavActive());
  for (const id of ALL_TOP_NAV_IDS) {
    const el = document.getElementById(id);
    if (el) {
      navClassObserver.observe(el, { attributes: true, attributeFilter: ["class"] });
    }
  }
  syncBottomNavActive();

  // ── 2. Voice Push-to-Talk Button in Chat Composer (#chatVoiceBtn) ──────────
  let voiceListening = false;
  let activeRecognition: SpeechRecognitionInstanceLike | null = null;
  let voiceBtn = document.getElementById("chatVoiceBtn") as HTMLButtonElement | null;

  const showChatBanner = (message: string): void => {
    const banner = document.getElementById("chatErrorBanner");
    if (!banner) return;
    banner.textContent = message;
    banner.classList.remove("hidden");
  };

  const syncVoiceBtn = (): void => {
    if (!voiceBtn) return;
    voiceBtn.textContent = voiceListening ? t("listening") : t("voice");
    voiceBtn.setAttribute("aria-pressed", voiceListening ? "true" : "false");
    voiceBtn.classList.toggle("is-listening", voiceListening);
  };

  const stopVoice = (): void => {
    if (activeRecognition) {
      try {
        activeRecognition.stop();
      } catch {
        // Ignore stop errors if already ended
      }
      activeRecognition = null;
    }
    voiceListening = false;
    syncVoiceBtn();
  };

  const startVoice = (): void => {
    const win = window as MobileWindow;
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      showChatBanner(t("voiceUnsupported"));
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = getLang() === "pl" ? "pl-PL" : "en-US";
      rec.continuous = false;
      rec.interimResults = false;

      rec.onresult = (event: SpeechRecognitionEventLike) => {
        const results = event.results;
        if (!results) return;
        const parts: string[] = [];
        for (let i = 0; i < results.length; i += 1) {
          const text = results[i]?.[0]?.transcript?.trim();
          if (text) parts.push(text);
        }
        const transcript = parts.join(" ").trim();
        if (!transcript) return;
        const input = document.getElementById("chatInput") as HTMLTextAreaElement | null;
        if (!input) return;
        const existing = input.value;
        const sep = existing.length > 0 && !/\s$/.test(existing) ? " " : "";
        input.value = `${existing}${sep}${transcript}`;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
      };

      rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
        const code = event.error ?? "unknown";
        if (code !== "aborted") {
          showChatBanner(`${t("voiceError")}${code}`);
        }
        activeRecognition = null;
        voiceListening = false;
        syncVoiceBtn();
      };

      rec.onend = () => {
        activeRecognition = null;
        voiceListening = false;
        syncVoiceBtn();
      };

      activeRecognition = rec;
      voiceListening = true;
      syncVoiceBtn();
      rec.start();
    } catch {
      activeRecognition = null;
      voiceListening = false;
      syncVoiceBtn();
      showChatBanner(t("voiceUnsupported"));
    }
  };

  const composerLeft = document.querySelector<HTMLElement>(".composer-left");
  if (composerLeft && !voiceBtn) {
    voiceBtn = document.createElement("button");
    voiceBtn.type = "button";
    voiceBtn.id = "chatVoiceBtn";
    voiceBtn.className = "button secondary chat-voice-btn";
    voiceBtn.addEventListener("click", () => {
      if (voiceListening) stopVoice();
      else startVoice();
    });
    composerLeft.appendChild(voiceBtn);
    syncVoiceBtn();
  }

  // ── 3. Opt-in PWA / Desktop Notifications for Waiting Inbox ────────────────
  let lastWaitingCount: number | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let mountingOps = false;
  let mountingInbox = false;

  const showOpsBanner = (message: string): void => {
    const banner = document.getElementById("opsErrorBanner");
    if (!banner) return;
    banner.textContent = message;
    banner.classList.remove("hidden");
  };

  const handleWaitingCount = (count: number): void => {
    if (!Number.isFinite(count) || count < 0) return;
    if (lastWaitingCount === null) {
      lastWaitingCount = count;
      return;
    }
    if (count > lastWaitingCount && isAlertsActive()) {
      const body =
        count === 1
          ? t("notifyBodyOne")
          : t("notifyBodyMany").replace("{n}", String(count));
      try {
        new Notification("CAESAR", {
          body,
          tag: "caesar-waiting-inbox",
        });
      } catch {
        // Ignore notification construction errors in restricted webviews
      }
    }
    lastWaitingCount = count;
  };

  const pollWaitingCount = async (): Promise<void> => {
    if (!isAlertsActive()) return;
    try {
      const res = await fetch("/api/operations/summary");
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; summary?: { waitingCount?: number } };
      const count = data.summary?.waitingCount;
      if (typeof count === "number") {
        handleWaitingCount(count);
      }
    } catch {
      // Non-blocking background check
    }
  };

  const syncPolling = (): void => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (isAlertsActive()) {
      void pollWaitingCount();
      pollTimer = setInterval(() => {
        void pollWaitingCount();
      }, 30_000);
    }
  };

  const syncNotifyButtons = (): void => {
    const active = isAlertsActive();
    const label = active ? t("alertsOn") : t("alertsOff");
    const pressed = active ? "true" : "false";

    const primary = document.getElementById("waitingNotifyBtn") as HTMLButtonElement | null;
    if (primary) {
      primary.textContent = label;
      primary.setAttribute("aria-pressed", pressed);
      primary.classList.toggle("is-active", active);
    }

    const menuBtn = document.querySelector<HTMLButtonElement>("[data-waiting-notify-menu]");
    if (menuBtn) {
      menuBtn.textContent = label;
      menuBtn.setAttribute("aria-pressed", pressed);
      menuBtn.classList.toggle("is-active", active);
    }
  };

  const toggleAlerts = async (): Promise<void> => {
    if (isAlertsActive()) {
      writeAlertsStored(false);
      syncPolling();
      syncNotifyButtons();
      return;
    }

    if (typeof Notification === "undefined") {
      writeAlertsStored(false);
      showOpsBanner(t("alertsUnsupported"));
      syncNotifyButtons();
      return;
    }

    if (Notification.permission === "denied") {
      writeAlertsStored(false);
      showOpsBanner(t("alertsDenied"));
      syncNotifyButtons();
      return;
    }

    let permission: NotificationPermission = Notification.permission;
    if (permission !== "granted") {
      try {
        permission = await Notification.requestPermission();
      } catch {
        permission = "denied";
      }
    }

    if (permission === "granted") {
      writeAlertsStored(true);
      syncPolling();
    } else {
      writeAlertsStored(false);
      if (permission === "denied") {
        showOpsBanner(t("alertsDenied"));
      }
    }
    syncNotifyButtons();
  };

  const mountOpsNotifyButton = (): void => {
    if (mountingOps) return;
    const bar = document.getElementById("opsWaitingBar");
    if (!bar) return;

    const existing = bar.querySelector<HTMLButtonElement>("#waitingNotifyBtn");
    if (existing) {
      syncNotifyButtons();
      return;
    }

    mountingOps = true;
    try {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "waitingNotifyBtn";
      btn.className = "button secondary waiting-notify-btn";
      btn.addEventListener("click", () => {
        void toggleAlerts();
      });

      const host =
        bar.querySelector<HTMLElement>(".ops-waiting-head") ??
        bar.querySelector<HTMLElement>(".ops-waiting-collapsed") ??
        bar;
      host.appendChild(btn);
      syncNotifyButtons();
    } finally {
      mountingOps = false;
    }
  };

  const mountInboxMenuNotifyButton = (): void => {
    if (mountingInbox) return;
    const menu = document.getElementById("inboxMenu");
    if (!menu) return;

    const existing = menu.querySelector<HTMLButtonElement>("[data-waiting-notify-menu]");
    if (existing) {
      syncNotifyButtons();
      return;
    }

    mountingInbox = true;
    try {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "inbox-menu-item waiting-notify-menu-btn";
      btn.dataset.waitingNotifyMenu = "1";
      btn.addEventListener("click", () => {
        void toggleAlerts();
      });
      menu.appendChild(btn);
      syncNotifyButtons();
    } finally {
      mountingInbox = false;
    }
  };

  const opsBar = document.getElementById("opsWaitingBar");
  if (opsBar) {
    mountOpsNotifyButton();
    const opsObserver = new MutationObserver(() => mountOpsNotifyButton());
    opsObserver.observe(opsBar, { childList: true });
  }

  const inboxMenu = document.getElementById("inboxMenu");
  if (inboxMenu) {
    mountInboxMenuNotifyButton();
    const inboxObserver = new MutationObserver(() => mountInboxMenuNotifyButton());
    inboxObserver.observe(inboxMenu, { childList: true });
  }

  window.addEventListener("caesar:waiting-count", (event: Event) => {
    const custom = event as CustomEvent<{ count?: number }>;
    if (typeof custom.detail?.count === "number") {
      handleWaitingCount(custom.detail.count);
    }
  });

  syncPolling();

  // ── 4. Sync EN/PL labels on html[lang] changes ─────────────────────────────
  const langObserver = new MutationObserver(() => {
    syncBottomNavLabels();
    syncVoiceBtn();
    syncNotifyButtons();
  });
  langObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initMobilePwa, { once: true });
  } else {
    initMobilePwa();
  }
}
