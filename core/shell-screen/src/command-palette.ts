type PaletteLang = "en" | "pl";

interface PaletteItem {
  id: string;
  group: "tab" | "action";
  label: Record<PaletteLang, string>;
  keywords: string;
  run: () => void | Promise<void>;
}

interface InboxCounts {
  approvals: number;
  proposals: number;
  missions: number;
}

const paletteCopy: Record<PaletteLang, Record<string, string>> = {
  en: {
    eyebrow: "COMMAND PALETTE · CTRL+K",
    title: "Jump or run action",
    placeholder: "Search tabs and quick actions…",
    empty: "No matching tabs or actions.",
    groupTab: "TAB",
    groupAction: "ACTION",
    waiting: "Waiting",
    inboxEmpty: "Nothing waiting right now.",
    inboxApprovals: "Pending approvals",
    inboxProposals: "Brain proposals",
    inboxMissions: "Missions awaiting approval",
    inboxRefresh: "Refresh",
    doctorRunning: "Running CAESAR Doctor…",
    doctorDone: "Doctor status",
    doctorFailed: "Doctor check failed.",
    cuaStopped: "Emergency CUA stop executed.",
    cuaFailed: "Emergency CUA stop failed.",
  },
  pl: {
    eyebrow: "PALETA POLECEŃ · CTRL+K",
    title: "Przejdź lub wykonaj akcję",
    placeholder: "Szukaj kart i szybkich akcji…",
    empty: "Brak pasujących kart ani akcji.",
    groupTab: "KARTA",
    groupAction: "AKCJA",
    waiting: "Czeka",
    inboxEmpty: "Nic obecnie nie czeka.",
    inboxApprovals: "Oczekujące zgody",
    inboxProposals: "Propozycje Brain",
    inboxMissions: "Misje do zatwierdzenia",
    inboxRefresh: "Odśwież",
    doctorRunning: "Uruchamianie CAESAR Doctor…",
    doctorDone: "Status Doctor",
    doctorFailed: "Sprawdzenie Doctor nie powiodło się.",
    cuaStopped: "Wykonano awaryjny stop CUA.",
    cuaFailed: "Awaryjny stop CUA nie powiódł się.",
  },
};

function currentLang(): PaletteLang {
  return typeof document !== "undefined" && document.documentElement.lang === "pl" ? "pl" : "en";
}

function pTr(key: string): string {
  return paletteCopy[currentLang()][key] ?? key;
}

function escHtml(v: unknown): string {
  return String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function clickById(id: string): void {
  const el = document.getElementById(id) as HTMLElement | null;
  el?.click();
}

function openDeskSubtab(subtabId: string): void {
  clickById("navDesk");
  setTimeout(() => clickById(subtabId), 0);
}

export function wireCommandPalette(): void {
  if (typeof document === "undefined") return;

  const dialog = document.getElementById("commandPaletteDialog") as HTMLDialogElement | null;
  const input = document.getElementById("commandPaletteInput") as HTMLInputElement | null;
  const list = document.getElementById("commandPaletteList") as HTMLElement | null;
  const statusEl = document.getElementById("commandPaletteStatus") as HTMLElement | null;
  const closeBtn = document.getElementById("closeCommandPalette") as HTMLButtonElement | null;
  const inboxBtn = document.getElementById("inboxToggle") as HTMLButtonElement | null;
  const inboxLabel = document.getElementById("inboxToggleLabel") as HTMLElement | null;
  const inboxBadge = document.getElementById("inboxCountBadge") as HTMLElement | null;
  const inboxMenu = document.getElementById("inboxMenu") as HTMLElement | null;

  let activeIndex = 0;
  let inboxCounts: InboxCounts = { approvals: 0, proposals: 0, missions: 0 };

  const setStatus = (msg: string) => {
    if (statusEl) statusEl.textContent = msg;
  };

  const closePalette = () => {
    if (dialog?.open) dialog.close();
  };

  const items: PaletteItem[] = [
    {
      id: "tab-workspaces",
      group: "tab",
      label: { en: "Workspaces", pl: "Obszary" },
      keywords: "workspaces home dashboard obszary",
      run: () => { clickById("navWorkspaces"); closePalette(); },
    },
    {
      id: "tab-chat",
      group: "tab",
      label: { en: "Chat & Agents", pl: "Czat i Agenci" },
      keywords: "chat agents crew czat agenci",
      run: () => { clickById("navChat"); closePalette(); },
    },
    {
      id: "tab-approvals",
      group: "tab",
      label: { en: "Approvals & Inbox", pl: "Zgody i skrzynka" },
      keywords: "approvals inbox egress zgody skrzynka",
      run: () => { clickById("navApprovals"); closePalette(); },
    },
    {
      id: "tab-brain",
      group: "tab",
      label: { en: "Brain (Tabularium)", pl: "Brain (Tabularium)" },
      keywords: "brain memory notes proposals pamiec",
      run: () => { clickById("navBrain"); closePalette(); },
    },
    {
      id: "tab-updater",
      group: "tab",
      label: { en: "Updates", pl: "Aktualizacje" },
      keywords: "updates build backup recovery aktualizacje",
      run: () => { clickById("navUpdater"); closePalette(); },
    },
    {
      id: "tab-desk",
      group: "tab",
      label: { en: "Desk", pl: "Pulpit" },
      keywords: "desk board crew terminal pulpit",
      run: () => { clickById("navDesk"); closePalette(); },
    },
    {
      id: "tab-business",
      group: "tab",
      label: { en: "Desk · Business", pl: "Pulpit · Biznes" },
      keywords: "business goals audience card finances biznes cele",
      run: () => { openDeskSubtab("deskTabBusiness"); closePalette(); },
    },
    {
      id: "tab-missions",
      group: "tab",
      label: { en: "Desk · Missions", pl: "Pulpit · Misje" },
      keywords: "missions plan approve misje",
      run: () => { openDeskSubtab("deskTabMissions"); closePalette(); },
    },
    {
      id: "tab-desktop",
      group: "tab",
      label: { en: "Desk · Desktop & CUA", pl: "Pulpit · Pulpit lok. i CUA" },
      keywords: "desktop memory scribe clipboard cua",
      run: () => { openDeskSubtab("deskTabDesktop"); closePalette(); },
    },
    {
      id: "action-new-chat",
      group: "action",
      label: { en: "New chat", pl: "Nowy czat" },
      keywords: "new chat conversation nowy czat",
      run: () => {
        clickById("navChat");
        setTimeout(() => clickById("newChatSession"), 50);
        closePalette();
      },
    },
    {
      id: "action-toggle-theme",
      group: "action",
      label: { en: "Toggle theme (Neo-Roma / Neutral)", pl: "Przełącz motyw (Neo-Roma / Neutralny)" },
      keywords: "theme dark light neo-roma neutral motyw",
      run: () => { clickById("themeToggle"); closePalette(); },
    },
    {
      id: "action-open-appearance",
      group: "action",
      label: { en: "Appearance: theme, palette, motion, language", pl: "Wygląd: motyw, paleta, ruch, język" },
      keywords: "appearance palette colour color ember neon ice aurum motion wyglad paleta kolor ruch",
      run: () => { closePalette(); clickById("appearanceBtn"); },
    },
    {
      id: "action-switch-lang",
      group: "action",
      label: { en: "Switch language (EN / PL)", pl: "Zmień język (EN / PL)" },
      keywords: "language english polish jezyk en pl",
      run: () => { clickById("language"); closePalette(); },
    },
    {
      id: "action-open-approvals",
      group: "action",
      label: { en: "Open Approvals / Inbox", pl: "Otwórz Zgody / Skrzynkę" },
      keywords: "open approvals inbox waiting zgody czeka",
      run: () => { clickById("navApprovals"); closePalette(); },
    },
    {
      id: "action-run-doctor",
      group: "action",
      label: { en: "Run Doctor", pl: "Uruchom Doctor" },
      keywords: "doctor diagnostics health check diagnostyka",
      run: async () => {
        setStatus(pTr("doctorRunning"));
        try {
          const res = await fetch("/api/harness/tools/doctor.run/invoke", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ args: {} }),
          });
          const data = (await res.json()) as { ok?: boolean; data?: { status?: string; checks?: unknown[] } };
          if (res.ok && data.ok) {
            const st = data.data?.status ?? "ok";
            const count = Array.isArray(data.data?.checks) ? data.data.checks.length : 0;
            setStatus(`${pTr("doctorDone")}: ${st} (${count})`);
          } else {
            setStatus(pTr("doctorFailed"));
          }
        } catch {
          setStatus(pTr("doctorFailed"));
        }
      },
    },
    {
      id: "action-cua-stop",
      group: "action",
      label: { en: "Emergency CUA Stop", pl: "Awaryjny stop CUA" },
      keywords: "emergency stop cua abort kill computer use awaryjny",
      run: async () => {
        try {
          const res = await fetch("/api/desktop/cua/stop", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ reason: "Command palette emergency stop" }),
          });
          setStatus(res.ok ? pTr("cuaStopped") : pTr("cuaFailed"));
        } catch {
          setStatus(pTr("cuaFailed"));
        }
      },
    },
  ];

  const filteredItems = (): PaletteItem[] => {
    const q = (input?.value ?? "").trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const en = item.label.en.toLowerCase();
      const pl = item.label.pl.toLowerCase();
      return en.includes(q) || pl.includes(q) || item.keywords.includes(q);
    });
  };

  const renderPalette = () => {
    const l = currentLang();
    const eyebrow = document.getElementById("commandPaletteEyebrow");
    const title = document.getElementById("commandPaletteTitle");
    if (eyebrow) eyebrow.textContent = pTr("eyebrow");
    if (title) title.textContent = pTr("title");
    if (input) input.placeholder = pTr("placeholder");
    if (!list) return;

    const matches = filteredItems();
    if (activeIndex >= matches.length) activeIndex = Math.max(0, matches.length - 1);

    if (matches.length === 0) {
      list.innerHTML = `<p class="dialog-copy">${escHtml(pTr("empty"))}</p>`;
      return;
    }

    list.innerHTML = matches
      .map(
        (item, idx) =>
          `<button type="button" class="cmd-palette-item${idx === activeIndex ? " active" : ""}" role="option" aria-selected="${idx === activeIndex}" data-cmd-item="${escHtml(item.id)}"><span>${escHtml(item.label[l])}</span><small>${escHtml(pTr(item.group === "tab" ? "groupTab" : "groupAction"))}</small></button>`,
      )
      .join("");

    list.querySelectorAll<HTMLButtonElement>("[data-cmd-item]").forEach((btn) => {
      btn.onclick = () => {
        const found = items.find((i) => i.id === btn.dataset.cmdItem);
        if (found) void found.run();
      };
    });
  };

  const openPalette = () => {
    if (!dialog) return;
    activeIndex = 0;
    setStatus("");
    if (input) input.value = "";
    renderPalette();
    if (!dialog.open) dialog.showModal();
    input?.focus();
  };

  const renderInbox = () => {
    if (inboxLabel) inboxLabel.textContent = pTr("waiting");
    const total = inboxCounts.approvals + inboxCounts.proposals + inboxCounts.missions;
    if (inboxBadge) {
      inboxBadge.textContent = String(total);
      inboxBadge.classList.toggle("hidden", total === 0);
    }
    if (!inboxMenu) return;

    inboxMenu.innerHTML =
      `<button type="button" class="inbox-menu-item" data-inbox-jump="approvals"><span>${escHtml(pTr("inboxApprovals"))}</span><strong>${inboxCounts.approvals}</strong></button>` +
      `<button type="button" class="inbox-menu-item" data-inbox-jump="brain"><span>${escHtml(pTr("inboxProposals"))}</span><strong>${inboxCounts.proposals}</strong></button>` +
      `<button type="button" class="inbox-menu-item" data-inbox-jump="missions"><span>${escHtml(pTr("inboxMissions"))}</span><strong>${inboxCounts.missions}</strong></button>` +
      (total === 0 ? `<p class="inbox-menu-empty">${escHtml(pTr("inboxEmpty"))}</p>` : "") +
      `<button type="button" class="inbox-menu-item inbox-menu-refresh" data-inbox-refresh="1"><span>${escHtml(pTr("inboxRefresh"))}</span></button>`;

    inboxMenu.querySelectorAll<HTMLButtonElement>("[data-inbox-jump]").forEach((btn) => {
      btn.onclick = () => {
        const dest = btn.dataset.inboxJump;
        inboxMenu.classList.add("hidden");
        inboxBtn?.setAttribute("aria-expanded", "false");
        if (dest === "approvals") clickById("navApprovals");
        else if (dest === "brain") clickById("navBrain");
        else if (dest === "missions") openDeskSubtab("deskTabMissions");
      };
    });
    inboxMenu.querySelector<HTMLButtonElement>("[data-inbox-refresh]")?.addEventListener("click", () => {
      void refreshInboxCounts();
    });
  };

  const refreshInboxCounts = async () => {
    const [appRes, propRes, misRes] = await Promise.all([
      fetch("/api/approvals").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/brain/proposals").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/missions").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    const approvals = Array.isArray((appRes as { approvals?: Array<{ status?: string }> } | null)?.approvals)
      ? (appRes as { approvals: Array<{ status?: string }> }).approvals.filter((a) => a.status === "pending").length
      : 0;
    const proposals = Array.isArray((propRes as { proposals?: Array<{ status?: string }> } | null)?.proposals)
      ? (propRes as { proposals: Array<{ status?: string }> }).proposals.filter((p) => !p.status || p.status === "pending").length
      : 0;
    const missions = Array.isArray((misRes as { missions?: Array<{ status?: string }> } | null)?.missions)
      ? (misRes as { missions: Array<{ status?: string }> }).missions.filter((m) => m.status === "awaiting_approval").length
      : 0;
    inboxCounts = { approvals, proposals, missions };
    renderInbox();
  };

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (dialog?.open) closePalette();
      else openPalette();
    }
  });

  closeBtn?.addEventListener("click", closePalette);
  document.getElementById("sidebarCmdTrigger")?.addEventListener("click", openPalette);
  dialog?.addEventListener("click", (e) => {
    if (e.target === dialog) closePalette();
  });

  input?.addEventListener("input", () => {
    activeIndex = 0;
    renderPalette();
  });

  input?.addEventListener("keydown", (e) => {
    const matches = filteredItems();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (matches.length > 0) {
        activeIndex = (activeIndex + 1) % matches.length;
        renderPalette();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (matches.length > 0) {
        activeIndex = (activeIndex - 1 + matches.length) % matches.length;
        renderPalette();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = matches[activeIndex];
      if (target) void target.run();
    }
  });

  inboxBtn?.addEventListener("click", () => {
    if (!inboxMenu) return;
    const opening = inboxMenu.classList.contains("hidden");
    inboxMenu.classList.toggle("hidden", !opening);
    inboxBtn.setAttribute("aria-expanded", String(opening));
    if (opening) void refreshInboxCounts();
  });

  document.addEventListener("click", (e) => {
    if (!inboxMenu || !inboxBtn || inboxMenu.classList.contains("hidden")) return;
    const target = e.target as Node | null;
    if (target && !inboxMenu.contains(target) && !inboxBtn.contains(target)) {
      inboxMenu.classList.add("hidden");
      inboxBtn.setAttribute("aria-expanded", "false");
    }
  });

  document.getElementById("language")?.addEventListener("click", () => {
    setTimeout(() => {
      renderInbox();
      if (dialog?.open) renderPalette();
    }, 0);
  });

  renderInbox();
  void refreshInboxCounts();
}

wireCommandPalette();
