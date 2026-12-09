type Lang = "en" | "pl";
type DeskTab = "board" | "crew" | "terminal" | "widgets" | "marketplace" | "devices" | "business" | "missions" | "desktop" | "engines" | "voice" | "media" | "integrations";
type Placement = "pane" | "side_dock" | "tab";

interface ModuleItem {
  manifest: { id: string; name: string; version: string };
  status: string;
}
interface WidgetViewItem {
  kind: string;
  id: string;
  title: string;
  state: string;
  lines: Array<{ label: string; value: string }>;
  note?: string;
}
interface MarketItem {
  id: string;
  name: string;
  version: string;
  summary: string;
  installedVersion: string | null;
  risk: string;
}
interface DeviceItem {
  id: string;
  name: string;
  lastSeenAt: string | null;
}
interface BusinessFigureItem {
  key: string;
  label: string;
  state: string;
  value: number | null;
  unit: string;
  source: string | null;
}
interface BusinessPageData {
  overview: BusinessFigureItem[];
  finances: { figures: BusinessFigureItem[]; bankAccess: boolean };
  progress: BusinessFigureItem[];
  reach: BusinessFigureItem[];
  businessCard?: {
    brandName: string;
    tagline: string;
    offer: string;
    positioning: string;
    website: string;
    contact: string;
    stage: string;
    updatedAt: string;
  };
  goals?: Array<{
    id: string;
    title: string;
    horizon: string;
    progress: number;
    status: string;
  }>;
  audience?: Array<{
    id: string;
    name: string;
    painPoints: string[];
    channels: string[];
    estimatedReach: number;
    notes: string;
  }>;
  setupChecklist?: Array<{
    id: string;
    label: string;
    done: boolean;
    updatedAt: string | null;
  }>;
  setupReadinessPercent?: number;
}
interface SkillsScanData {
  cards: Array<{ id: string; name: string; category: string; summary: string }>;
}
interface OmarchyStatusData {
  installed: boolean;
  files: string[];
  theme: { connected: boolean };
}
interface MissionViewItem {
  id: string;
  objective: string;
  status: string;
  statusText: string;
  planHash: string | null;
  progress: { done: number; total: number; percent: number };
  cards: Array<{ idx: number; title: string; agent: string; status: string; needs: number[]; blockedBy: number[]; document: string | null }>;
  actions: string[];
  plannerPrompt?: { attempt: number; prompt: string } | null;
}

interface BoardData {
  tasks: Array<{ id: string; title: string; status: string }>;
  runs: Array<{ id: string; label: string; agentId: string; machine: string; status: string }>;
  notes: Array<{ id: string; text: string; color: string }>;
  orders: Array<{ id: string; title: string; targetAgent: string; status: string }>;
}
interface CrewData {
  roles: Array<{ id: string; name: Record<Lang, string>; defaultBudgetTokens: number }>;
  members: Array<{ id: string; name: string; roleId: string; connectorId: string; room: string; status: string }>;
}
interface TerminalData {
  placement: Placement;
  hidden: boolean;
  split: 1 | 2 | 3 | 4;
  ratios: number[];
  paneSessionIds: string[];
  sessions: Array<{ id: string; title: string; cwd: string; lines: string[]; totalBytes: number }>;
  savedLayouts: Array<{ name: string; placement: Placement; split: number }>;
}

const copy: Record<Lang, Record<string, string>> = {
  en: {
    navDesk: "Desk", board: "Board", crew: "Crew", terminal: "Terminal",
    widgets: "Widgets", marketplace: "Marketplace", devices: "Devices", pairDevice: "Pair device", forget: "Forget",
    addTask: "Add task", addNote: "Add note", addOrder: "Create order", dispatch: "Dispatch", stop: "Stop",
    hire: "Hire agent", retire: "Retire", restore: "Restore",
    pane: "Pane", side_dock: "Side dock", tab: "Tab", split: "Split", exitSplit: "Exit split (Esc)",
    saveLayout: "Save layout", sendLine: "Run", narrow: "−", widen: "+",
    localDesktop: "Desktop", localEngines: "Engines", localVoice: "Voice", localMedia: "Media", localIntegrations: "Mail & Cal",
    voiceOff: "Enable voice", voiceOn: "Disable voice", previewStory: "Preview story",
    bizCard: "Business Card", bizBrand: "Brand name", bizTagline: "Tagline", bizOffer: "Offer", bizStage: "Stage", bizSaveCard: "Save card",
    bizGoals: "Goals", bizGoalPlaceholder: "New goal…", bizAddGoal: "Add goal", bizNoGoals: "No goals yet.",
    bizAudience: "Your Audience", bizAudiencePlaceholder: "Audience segment…", bizAddAudience: "Add segment", bizNoAudience: "No audience segments yet.",
    bizSetup: "Business Setup", bizReadiness: "Readiness", bizDone: "Done", bizTodo: "To do", bizDelete: "Delete",
    bizFinancesReach: "Finances & Reach", bizProgress: "Progress", bizSkills: "Skills",
    cuaTitle: "Computer Use (CUA)", cuaEnable: "Enable CUA", cuaDisable: "Disable CUA", cuaStop: "Emergency stop",
  },
  pl: {
    navDesk: "Pulpit", board: "Tablica", crew: "Załoga", terminal: "Terminal",
    widgets: "Widżety", marketplace: "Katalog", devices: "Urządzenia", pairDevice: "Sparuj urządzenie", forget: "Zapomnij",
    addTask: "Dodaj zadanie", addNote: "Dodaj notatkę", addOrder: "Utwórz zlecenie", dispatch: "Wyślij", stop: "Zatrzymaj",
    hire: "Zatrudnij agenta", retire: "Wycofaj", restore: "Przywróć",
    pane: "Panel", side_dock: "Dok boczny", tab: "Karta", split: "Podział", exitSplit: "Zamknij podział (Esc)",
    saveLayout: "Zapisz układ", sendLine: "Wykonaj", narrow: "−", widen: "+",
    localDesktop: "Pulpit lok.", localEngines: "Silniki", localVoice: "Głos", localMedia: "Media", localIntegrations: "Poczta i kal.",
    voiceOff: "Włącz głos", voiceOn: "Wyłącz głos", previewStory: "Podgląd historii",
    bizCard: "Wizytówka firmy", bizBrand: "Nazwa marki", bizTagline: "Hasło", bizOffer: "Oferta", bizStage: "Etap", bizSaveCard: "Zapisz wizytówkę",
    bizGoals: "Cele", bizGoalPlaceholder: "Nowy cel…", bizAddGoal: "Dodaj cel", bizNoGoals: "Brak celów.",
    bizAudience: "Twoi odbiorcy", bizAudiencePlaceholder: "Segment odbiorców…", bizAddAudience: "Dodaj segment", bizNoAudience: "Brak segmentów odbiorców.",
    bizSetup: "Konfiguracja biznesu", bizReadiness: "Gotowość", bizDone: "Gotowe", bizTodo: "Do zrobienia", bizDelete: "Usuń",
    bizFinancesReach: "Finanse i zasięg", bizProgress: "Postęp", bizSkills: "Umiejętności",
    cuaTitle: "Sterowanie pulpitem (CUA)", cuaEnable: "Włącz CUA", cuaDisable: "Wyłącz CUA", cuaStop: "Stop awaryjny",
  },
};

const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const lang = (): Lang => (document.documentElement.lang === "pl" ? "pl" : "en");
const tr = (k: string) => copy[lang()][k] ?? k;
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;

const desk = {
  tab: "board" as DeskTab,
  modules: [] as ModuleItem[],
  board: null as BoardData | null,
  crew: null as CrewData | null,
  terminal: null as TerminalData | null,
  widgets: [] as WidgetViewItem[],
  marketplace: [] as MarketItem[],
  marketQuery: "",
  devices: [] as DeviceItem[],
  pairingCode: "",
  business: null as BusinessPageData | null,
  skills: null as SkillsScanData | null,
  omarchy: null as OmarchyStatusData | null,
  missions: [] as MissionViewItem[],
  executorConnected: false,
  desktop: null as {
    memory: { paused: boolean; blockedApps: string[]; driverStatus: string; observations: Array<{ id: string; appName: string; summary: string }>; reflectProposals: Array<{ id: string; title: string; status: string }> };
    clipboard: { retentionDays: number; driverStatus: string; items: Array<{ id: string; text: string; sourceApp: string }> };
    scribe: { modelConnected: boolean; mutedRules: string[] };
    cua?: { enabled: boolean; aborted: boolean; platform: string; driverConnected: boolean; browserDriverConnected: boolean };
  } | null,
  engines: null as {
    engines: { engines: Array<{ kind: string; state: string; driverId: string | null }>; models: Array<{ id: string; name: string; spdxLicense: string; loaded: boolean }> };
    license: { productLicense: string; proGating: boolean; compliant: boolean; entries: Array<{ name: string; spdx: string; compatible: boolean }> };
    activity: Array<{ id: string; agentId: string; action: string; summary: string; timestamp: string }>;
  } | null,
  scribeSuggestions: [] as Array<{ original: string; replacement: string; reason: string }>,
  voice: null as {
    status: { enabled: boolean; consent: string; recognizer: string; wakeDetector: string; sink: string; wake: string; indicator: boolean; audioPolicy: string; canDictate: { ok: boolean; reason: string | null } };
    library: Array<{ id: string; name: string; source: string; text: string }>;
  } | null,
  media: null as {
    status: { enabled: boolean; executor: string; verifier: string; reason: string | null; allowRemote: boolean };
    queue: Array<{ id: string; title: string; status: string; shots: number; waiting: string | null; hasCredential: boolean }>;
  } | null,
  mediaPreview: null as { title: string; shotCount: number; planHash: string; note: string } | null,
  integrations: null as {
    connections: Array<{ provider: string; connected: boolean }>;
    pendingConfirmations: Array<{ id: string; provider: string; to: string; subject: string }>;
  } | null,
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const data = (await res.json()) as T & { ok?: boolean };
  if (!res.ok || data.ok === false) throw new Error("request_failed");
  return data;
}

async function refreshDesk(): Promise<void> {
  const l = lang();
  const [m, b, c, t, w, mp, d, biz, sk, om, ms, ogd, oge, ogv, ogm, ogi] = await Promise.all([
    api<{ modules: ModuleItem[] }>("/api/modules").catch(() => null),
    api<{ board: BoardData; executorConnected?: boolean }>("/api/board").catch(() => null),
    api<{ crew: CrewData }>("/api/crew").catch(() => null),
    api<{ terminal: TerminalData }>("/api/terminal").catch(() => null),
    api<{ views: WidgetViewItem[] }>(`/api/widgets/render?lang=${l}`).catch(() => null),
    api<{ results: MarketItem[] }>(`/api/marketplace?lang=${l}&q=${encodeURIComponent(desk.marketQuery)}`).catch(() => null),
    api<{ devices: DeviceItem[] }>("/api/devices").catch(() => null),
    api<{ business: BusinessPageData }>("/api/business").catch(() => null),
    api<SkillsScanData>("/api/skills").catch(() => null),
    api<{ omarchy: OmarchyStatusData }>("/api/omarchy/status").catch(() => null),
    api<{ missions: MissionViewItem[]; executorConnected?: boolean }>(`/api/missions?lang=${l}`).catch(() => null),
    api<NonNullable<typeof desk.desktop>>("/api/desktop").catch(() => null),
    api<NonNullable<typeof desk.engines>>("/api/engines").catch(() => null),
    api<NonNullable<typeof desk.voice>>("/api/voice").catch(() => null),
    api<NonNullable<typeof desk.media>>("/api/media").catch(() => null),
    api<NonNullable<typeof desk.integrations>>("/api/integrations").catch(() => null),
  ]);
  if (m) desk.modules = m.modules;
  if (b) {
    desk.board = b.board;
    if (typeof b.executorConnected === "boolean") desk.executorConnected = b.executorConnected;
  }
  if (c) desk.crew = c.crew;
  if (t) desk.terminal = t.terminal;
  desk.widgets = w?.views ?? [];
  desk.marketplace = mp?.results ?? [];
  if (d) desk.devices = d.devices;
  desk.business = biz?.business ?? null;
  desk.skills = sk ?? null;
  desk.omarchy = om?.omarchy ?? null;
  desk.missions = ms?.missions ?? [];
  if (typeof ms?.executorConnected === "boolean") desk.executorConnected = ms.executorConnected;
  desk.desktop = ogd ?? null;
  desk.engines = oge ?? null;
  desk.voice = ogv ?? null;
  desk.media = ogm ?? null;
  desk.integrations = ogi ?? null;
  renderDesk();
}

function renderDesk(): void {
  const nav = byId("navDesk");
  if (nav) (nav.querySelector("span") ?? nav).textContent = tr("navDesk");
  const modStrip = byId("deskModulesStrip");
  if (modStrip && desk.modules.length) {
    modStrip.innerHTML = desk.modules
      .map(
        (m) => `<button type="button" class="mini-btn" data-toggle-mod="${esc(m.manifest.id)}" data-next-enabled="${m.status !== "enabled"}">${esc(m.manifest.id)}: ${esc(m.status)}</button>`,
      )
      .join("");
    modStrip.querySelectorAll<HTMLButtonElement>("[data-toggle-mod]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/modules/${encodeURIComponent(btn.dataset.toggleMod!)}/toggle`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: btn.dataset.nextEnabled === "true" }),
        });
        await refreshDesk();
      };
    });
  }
  byId("deskTabBoard")?.classList.toggle("active", desk.tab === "board");
  byId("deskTabCrew")?.classList.toggle("active", desk.tab === "crew");
  byId("deskTabTerminal")?.classList.toggle("active", desk.tab === "terminal");
  byId("deskTabWidgets")?.classList.toggle("active", desk.tab === "widgets");
  byId("deskTabMarketplace")?.classList.toggle("active", desk.tab === "marketplace");
  byId("deskTabDevices")?.classList.toggle("active", desk.tab === "devices");
  byId("deskTabBusiness")?.classList.toggle("active", desk.tab === "business");
  byId("deskTabMissions")?.classList.toggle("active", desk.tab === "missions");
  byId("deskTabDesktop")?.classList.toggle("active", desk.tab === "desktop");
  byId("deskTabEngines")?.classList.toggle("active", desk.tab === "engines");
  byId("deskTabVoice")?.classList.toggle("active", desk.tab === "voice");
  byId("deskTabMedia")?.classList.toggle("active", desk.tab === "media");
  byId("deskTabIntegrations")?.classList.toggle("active", desk.tab === "integrations");
  const setLabel = (id: string, key: string) => { const el = byId(id); if (el) (el.querySelector("span") ?? el).textContent = tr(key); };
  setLabel("deskTabDesktop", "localDesktop");
  setLabel("deskTabEngines", "localEngines");
  setLabel("deskTabVoice", "localVoice");
  setLabel("deskTabMedia", "localMedia");
  setLabel("deskTabIntegrations", "localIntegrations");
  setLabel("deskMediaPreviewBtn", "previewStory");
  byId("deskBoardPane")?.classList.toggle("hidden", desk.tab !== "board");
  byId("deskCrewPane")?.classList.toggle("hidden", desk.tab !== "crew");
  byId("deskTerminalPane")?.classList.toggle("hidden", desk.tab !== "terminal");
  byId("deskWidgetsPane")?.classList.toggle("hidden", desk.tab !== "widgets");
  byId("deskMarketplacePane")?.classList.toggle("hidden", desk.tab !== "marketplace");
  byId("deskDevicesPane")?.classList.toggle("hidden", desk.tab !== "devices");
  byId("deskBusinessPane")?.classList.toggle("hidden", desk.tab !== "business");
  byId("deskMissionsPane")?.classList.toggle("hidden", desk.tab !== "missions");
  byId("deskDesktopPane")?.classList.toggle("hidden", desk.tab !== "desktop");
  byId("deskEnginesPane")?.classList.toggle("hidden", desk.tab !== "engines");
  byId("deskVoicePane")?.classList.toggle("hidden", desk.tab !== "voice");
  byId("deskMediaPane")?.classList.toggle("hidden", desk.tab !== "media");
  byId("deskIntegrationsPane")?.classList.toggle("hidden", desk.tab !== "integrations");

  const boardList = byId("deskBoardContent");
  if (boardList && desk.board) {
    const tasksHtml = desk.board.tasks
      .map((t) => `<div class="desk-row"><span>${esc(t.title)}</span><small>${esc(t.status)}</small></div>`)
      .join("");
    const runsHtml = desk.board.runs
      .map(
        (r) => `<div class="desk-row"><span><strong>${esc(r.label)}</strong> · ${esc(r.agentId)} (${esc(r.machine)}) · ${esc(r.status)}</span>${r.status === "running" ? `<button type="button" class="button secondary" data-stop-run="${esc(r.id)}">${esc(tr("stop"))}</button>` : ""}</div>`,
      )
      .join("");
    const ordersHtml = desk.board.orders
      .map(
        (o) => `<div class="desk-row"><span>${esc(o.title)} → ${esc(o.targetAgent)} (${esc(o.status)})</span>${o.status === "queued" && desk.executorConnected ? `<button type="button" class="button primary" data-dispatch-order="${esc(o.id)}">${esc(tr("dispatch"))}</button>` : o.status === "queued" ? `<small>executor not connected</small>` : ""}</div>`,
      )
      .join("");
    boardList.innerHTML = `<div class="desk-col"><h3>Tasks (${desk.board.tasks.length})</h3>${tasksHtml}</div><div class="desk-col"><h3>Runs (${desk.board.runs.length})</h3>${runsHtml}</div><div class="desk-col"><h3>Orders (${desk.board.orders.length})</h3>${ordersHtml}</div>`;
    boardList.querySelectorAll<HTMLButtonElement>("[data-stop-run]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/board/runs/${encodeURIComponent(btn.dataset.stopRun!)}/stop`, { method: "POST" });
        await refreshDesk();
      };
    });
    boardList.querySelectorAll<HTMLButtonElement>("[data-dispatch-order]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/board/orders/${encodeURIComponent(btn.dataset.dispatchOrder!)}/dispatch`, { method: "POST" });
        await refreshDesk();
      };
    });
  }

  const crewList = byId("deskCrewContent");
  if (crewList && desk.crew) {
    crewList.innerHTML = desk.crew.members
      .map(
        (m) => `<div class="desk-row"><span><strong>${esc(m.name)}</strong> · ${esc(m.roleId)} · ${esc(m.room)} · ${esc(m.status)}</span><button type="button" class="button secondary" data-crew-act="${m.status === "active" ? "retire" : "restore"}" data-crew-id="${esc(m.id)}">${esc(tr(m.status === "active" ? "retire" : "restore"))}</button></div>`,
      )
      .join("");
    crewList.querySelectorAll<HTMLButtonElement>("[data-crew-id]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/crew/${encodeURIComponent(btn.dataset.crewId!)}/${btn.dataset.crewAct}`, { method: "POST" });
        await refreshDesk();
      };
    });
  }

  const termStage = byId("deskTerminalStage");
  if (termStage && desk.terminal) {
    const t = desk.terminal;
    termStage.className = `term-stage term-placement-${t.placement} term-split-${t.split}`;
    termStage.style.gridTemplateColumns = t.ratios.map((r) => `${r}fr`).join(" ");
    termStage.innerHTML = t.paneSessionIds
      .map((sid, idx) => {
        const s = t.sessions.find((x) => x.id === sid) ?? t.sessions[0]!;
        return `<div class="term-pane" data-pane="${idx}"><div class="term-pane-head"><strong>${esc(s.title)}</strong><small>${esc(s.cwd)} · ${s.lines.length}L</small>${idx < t.split - 1 ? `<span class="term-resize"><button type="button" data-resize-pane="${idx}" data-delta="-10">${tr("narrow")}</button><button type="button" data-resize-pane="${idx}" data-delta="10">${tr("widen")}</button></span>` : ""}</div><pre class="term-output">${esc(s.lines.join("\n"))}</pre></div>`;
      })
      .join("");
    termStage.querySelectorAll<HTMLButtonElement>("[data-resize-pane]").forEach((btn) => {
      btn.onclick = async () => {
        await api("/api/terminal/layout", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ resize: { paneIndex: Number(btn.dataset.resizePane), deltaPercent: Number(btn.dataset.delta) } }),
        });
        await refreshDesk();
      };
    });
    document.querySelectorAll<HTMLButtonElement>("[data-term-placement]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.termPlacement === t.placement);
    });
    document.querySelectorAll<HTMLButtonElement>("[data-term-split]").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.termSplit) === t.split);
    });
  }

  const widgetsEl = byId("deskWidgetsContent");
  if (widgetsEl) {
    widgetsEl.innerHTML = desk.widgets
      .map(
        (w) => `<div class="desk-col"><h3>${esc(w.title)} (${esc(w.state)})</h3>${w.lines.map((l) => `<div class="desk-row"><span>${esc(l.label)}</span><strong>${esc(l.value)}</strong></div>`).join("")}${w.note ? `<small>${esc(w.note)}</small>` : ""}</div>`,
      )
      .join("");
  }

  const marketEl = byId("deskMarketplaceContent");
  if (marketEl) {
    marketEl.innerHTML = desk.marketplace
      .map(
        (p) => `<div class="desk-row"><div><strong>${esc(p.name)}</strong> <small>v${esc(p.version)} · ${esc(p.risk)}</small><div>${esc(p.summary)}</div></div><small>${esc(p.installedVersion ? `installed v${p.installedVersion}` : "available")}</small></div>`,
      )
      .join("");
  }

  const pairingEl = byId("deskPairingCode");
  if (pairingEl) pairingEl.textContent = desk.pairingCode;
  const devicesEl = byId("deskDevicesContent");
  if (devicesEl) {
    devicesEl.innerHTML = desk.devices.length
      ? desk.devices
          .map(
            (d) => `<div class="desk-row"><span><strong>${esc(d.name)}</strong> · ${esc(d.lastSeenAt ?? "paired")}</span><button type="button" class="button secondary" data-forget-device="${esc(d.id)}">${esc(tr("forget"))}</button></div>`,
          )
          .join("")
      : `<p class="dialog-copy">No paired devices yet.</p>`;
    devicesEl.querySelectorAll<HTMLButtonElement>("[data-forget-device]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/devices/${encodeURIComponent(btn.dataset.forgetDevice!)}`, { method: "DELETE" });
        await refreshDesk();
      };
    });
  }

  const omStatusEl = byId("deskOmarchyStatus");
  if (omStatusEl && desk.omarchy) {
    omStatusEl.textContent = `Omarchy: ${desk.omarchy.installed ? "installed" : "not installed"} · theme: ${desk.omarchy.theme.connected ? "connected" : "not connected"}`;
  }
  const bizEl = byId("deskBusinessContent");
  if (bizEl && desk.business) {
    const fmtFig = (f: BusinessFigureItem) =>
      `<div class="desk-row"><span>${esc(f.label)}<br><small>${esc(f.source ?? "not connected")}</small></span><strong>${f.state === "connected" && f.value !== null ? `${esc(f.value)} ${esc(f.unit)}` : "not connected"}</strong></div>`;
    const card = desk.business.businessCard;
    const cardHtml = card
      ? `<div class="desk-col" id="bizCardSection"><h3>${esc(tr("bizCard"))}</h3>` +
        `<div class="desk-bar"><input class="text-input" id="bizBrandInput" placeholder="${esc(tr("bizBrand"))}" value="${esc(card.brandName)}"><input class="text-input" id="bizTaglineInput" placeholder="${esc(tr("bizTagline"))}" value="${esc(card.tagline)}"></div>` +
        `<div class="desk-bar"><input class="text-input" id="bizOfferInput" placeholder="${esc(tr("bizOffer"))}" value="${esc(card.offer)}"><select class="text-input" id="bizStageSelect"><option value="idea"${card.stage === "idea" ? " selected" : ""}>idea</option><option value="building"${card.stage === "building" ? " selected" : ""}>building</option><option value="launched"${card.stage === "launched" ? " selected" : ""}>launched</option><option value="scaling"${card.stage === "scaling" ? " selected" : ""}>scaling</option></select><button type="button" class="button primary" id="bizSaveCardBtn">${esc(tr("bizSaveCard"))}</button></div></div>`
      : "";
    const goals = desk.business.goals ?? [];
    const goalsHtml =
      `<div class="desk-col" id="bizGoalsSection"><h3>${esc(tr("bizGoals"))} (${goals.length})</h3>` +
      `<div class="desk-bar"><input class="text-input" id="bizGoalTitleInput" placeholder="${esc(tr("bizGoalPlaceholder"))}"><button type="button" class="button primary" id="bizAddGoalBtn">${esc(tr("bizAddGoal"))}</button></div>` +
      (goals.length
        ? goals
            .map(
              (g) =>
                `<div class="desk-row"><span><strong>${esc(g.title)}</strong> · ${esc(g.horizon)} · ${g.progress}% (${esc(g.status)})</span><button type="button" class="button secondary" data-del-goal="${esc(g.id)}">${esc(tr("bizDelete"))}</button></div>`,
            )
            .join("")
        : `<p class="dialog-copy">${esc(tr("bizNoGoals"))}</p>`) +
      `</div>`;
    const audience = desk.business.audience ?? [];
    const audienceHtml =
      `<div class="desk-col" id="bizAudienceSection"><h3>${esc(tr("bizAudience"))} (${audience.length})</h3>` +
      `<div class="desk-bar"><input class="text-input" id="bizAudienceNameInput" placeholder="${esc(tr("bizAudiencePlaceholder"))}"><button type="button" class="button primary" id="bizAddAudienceBtn">${esc(tr("bizAddAudience"))}</button></div>` +
      (audience.length
        ? audience
            .map(
              (a) =>
                `<div class="desk-row"><span><strong>${esc(a.name)}</strong> · ${a.estimatedReach} · ${esc(a.channels.join(", ") || "—")}</span><button type="button" class="button secondary" data-del-audience="${esc(a.id)}">${esc(tr("bizDelete"))}</button></div>`,
            )
            .join("")
        : `<p class="dialog-copy">${esc(tr("bizNoAudience"))}</p>`) +
      `</div>`;
    const setupItems = desk.business.setupChecklist ?? [];
    const setupPct = desk.business.setupReadinessPercent ?? 0;
    const setupHtml =
      `<div class="desk-col" id="bizSetupSection"><h3>${esc(tr("bizSetup"))} · ${esc(tr("bizReadiness"))}: ${setupPct}%</h3>` +
      setupItems
        .map(
          (item) =>
            `<div class="desk-row"><span>${esc(item.label)}</span><button type="button" class="button secondary" data-toggle-setup="${esc(item.id)}" data-next-done="${!item.done}">${esc(tr(item.done ? "bizDone" : "bizTodo"))}</button></div>`,
        )
        .join("") +
      `</div>`;
    const skillsHtml = (desk.skills?.cards ?? [])
      .map(
        (s) =>
          `<div class="desk-row"><span><strong>${esc(s.name)}</strong> · ${esc(s.category)}<br><small>${esc(s.summary)}</small></span><button type="button" class="button secondary" data-remove-skill="${esc(s.id)}">Remove</button></div>`,
      )
      .join("");
    bizEl.innerHTML =
      cardHtml +
      goalsHtml +
      audienceHtml +
      setupHtml +
      `<div class="desk-col"><h3>${esc(tr("bizFinancesReach"))}</h3>${[...desk.business.finances.figures, ...desk.business.reach].map(fmtFig).join("")}</div>` +
      `<div class="desk-col"><h3>${esc(tr("bizProgress"))}</h3>${desk.business.progress.map(fmtFig).join("")}</div>` +
      `<div class="desk-col"><h3>${esc(tr("bizSkills"))} (${desk.skills?.cards.length ?? 0})</h3>${skillsHtml || '<p class="dialog-copy">No skills on disk yet.</p>'}</div>`;
    byId("bizSaveCardBtn")?.addEventListener("click", async () => {
      await api("/api/business/card", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          brandName: byId<HTMLInputElement>("bizBrandInput")?.value ?? "",
          tagline: byId<HTMLInputElement>("bizTaglineInput")?.value ?? "",
          offer: byId<HTMLInputElement>("bizOfferInput")?.value ?? "",
          stage: byId<HTMLSelectElement>("bizStageSelect")?.value ?? "idea",
        }),
      });
      await refreshDesk();
    });
    byId("bizAddGoalBtn")?.addEventListener("click", async () => {
      const inp = byId<HTMLInputElement>("bizGoalTitleInput");
      if (!inp?.value.trim()) return;
      await api("/api/business/goals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: inp.value.trim() }),
      });
      inp.value = "";
      await refreshDesk();
    });
    bizEl.querySelectorAll<HTMLButtonElement>("[data-del-goal]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/business/goals/${encodeURIComponent(btn.dataset.delGoal!)}`, { method: "DELETE" });
        await refreshDesk();
      };
    });
    byId("bizAddAudienceBtn")?.addEventListener("click", async () => {
      const inp = byId<HTMLInputElement>("bizAudienceNameInput");
      if (!inp?.value.trim()) return;
      await api("/api/business/audience", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: inp.value.trim() }),
      });
      inp.value = "";
      await refreshDesk();
    });
    bizEl.querySelectorAll<HTMLButtonElement>("[data-del-audience]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/business/audience/${encodeURIComponent(btn.dataset.delAudience!)}`, { method: "DELETE" });
        await refreshDesk();
      };
    });
    bizEl.querySelectorAll<HTMLButtonElement>("[data-toggle-setup]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/business/setup/${encodeURIComponent(btn.dataset.toggleSetup!)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ done: btn.dataset.nextDone === "true" }),
        });
        await refreshDesk();
      };
    });
    bizEl.querySelectorAll<HTMLButtonElement>("[data-remove-skill]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/skills/${encodeURIComponent(btn.dataset.removeSkill!)}`, { method: "DELETE" });
        await refreshDesk();
      };
    });
  }

  const missionsEl = byId("deskMissionsContent");
  if (missionsEl) {
    const execNotice = desk.executorConnected
      ? ""
      : `<p class="dialog-copy" data-executor-status="not_connected">Executor: not connected (cards stay queued on Board; mission steps remain pending).</p>`;
    missionsEl.innerHTML = execNotice + (desk.missions.length
      ? desk.missions
          .map((m) => {
            const plannerHtml =
              m.status === "planning" && m.plannerPrompt
                ? `<div class="desk-col"><small>Planner prompt (attempt ${m.plannerPrompt.attempt}):</small><pre class="term-output">${esc(m.plannerPrompt.prompt)}</pre><textarea class="chat-input" rows="2" data-mission-plan-input="${esc(m.id)}" placeholder='[{"agent":"primary","title":"Step 1","needs":[]}]'></textarea><button type="button" class="button primary" data-mission-plan-submit="${esc(m.id)}">Submit plan</button></div>`
                : "";
            const hashHtml = m.planHash ? `<small>planHash: <code>${esc(m.planHash.slice(0, 12))}…</code></small>` : "";
            const cardsHtml = m.cards.length
              ? `<div class="desk-col">${m.cards
                  .map(
                    (c) => `<div class="desk-row"><span>#${c.idx + 1} <strong>${esc(c.title)}</strong> · ${esc(c.agent)}${c.blockedBy.length ? ` · blocked by #${c.blockedBy.map((n) => n + 1).join(",")}` : ""}${c.document ? ` · ${esc(c.document)}` : ""}</span><small>${esc(c.status)}</small></div>`,
                  )
                  .join("")}</div>`
              : "";
            const actionBtns = [
              m.actions.includes("approve") && m.planHash
                ? `<button type="button" class="button primary" data-mission-approve="${esc(m.id)}" data-plan-hash="${esc(m.planHash)}">Approve plan</button>`
                : "",
              m.status === "running"
                ? `<button type="button" class="button secondary" data-mission-sweep="${esc(m.id)}">Sweep</button>`
                : "",
              m.actions.includes("accept")
                ? `<button type="button" class="button primary" data-mission-ctrl="accept" data-mission-id="${esc(m.id)}">Accept</button>`
                : "",
              m.actions.includes("stop")
                ? `<button type="button" class="button secondary" data-mission-ctrl="stop" data-mission-id="${esc(m.id)}">Stop</button>`
                : "",
              m.actions.includes("cancel")
                ? `<button type="button" class="button secondary" data-mission-ctrl="cancel" data-mission-id="${esc(m.id)}">Cancel</button>`
                : "",
            ].join("");
            return `<article class="approval-card" data-mission-card="${esc(m.id)}"><div class="approval-head"><strong>${esc(m.id)} · ${esc(m.objective)}</strong><small>${esc(m.statusText)} · ${m.progress.done}/${m.progress.total}</small></div>${hashHtml}${plannerHtml}${cardsHtml}<div class="approval-actions">${actionBtns}</div></article>`;
          })
          .join("")
      : `<p class="dialog-copy">No missions yet.</p>`);

    missionsEl.querySelectorAll<HTMLButtonElement>("[data-mission-plan-submit]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.missionPlanSubmit!;
        const ta = missionsEl.querySelector<HTMLTextAreaElement>(`[data-mission-plan-input="${CSS.escape(id)}"]`);
        if (!ta?.value.trim()) return;
        await api(`/api/missions/${encodeURIComponent(id)}/plan`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: ta.value.trim() }),
        });
        await refreshDesk();
      };
    });
    missionsEl.querySelectorAll<HTMLButtonElement>("[data-mission-approve]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/missions/${encodeURIComponent(btn.dataset.missionApprove!)}/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ planHash: btn.dataset.planHash ?? "" }),
        });
        await refreshDesk();
      };
    });
    missionsEl.querySelectorAll<HTMLButtonElement>("[data-mission-sweep]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/missions/${encodeURIComponent(btn.dataset.missionSweep!)}/sweep`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        await refreshDesk();
      };
    });
    missionsEl.querySelectorAll<HTMLButtonElement>("[data-mission-ctrl]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/missions/${encodeURIComponent(btn.dataset.missionId!)}/control`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: btn.dataset.missionCtrl }),
        });
        await refreshDesk();
      };
    });
  }

  const desktopEl = byId("deskDesktopContent");
  if (desktopEl && desk.desktop) {
    const { memory, clipboard, scribe, cua } = desk.desktop;
    const scribeHtml = desk.scribeSuggestions.length
      ? desk.scribeSuggestions
          .map((s) => `<div class="desk-row"><span><code>${esc(s.original)}</code> → <strong>${esc(s.replacement)}</strong></span><small>${esc(s.reason)}</small></div>`)
          .join("")
      : `<p class="dialog-copy">Scribe offline rules ready (local model: ${scribe.modelConnected ? "connected" : "not_connected"}).</p>`;
    const clipHtml = clipboard.items
      .map((i) => `<div class="desk-row"><span>${esc(i.text.slice(0, 80))}</span><small>${esc(i.sourceApp)}</small></div>`)
      .join("");
    const cuaHtml = cua
      ? `<div class="desk-col"><h3>${esc(tr("cuaTitle"))}</h3><div class="desk-row"><span>Platform</span><strong>${esc(cua.platform)}</strong></div><div class="desk-row"><span>State</span><strong>${cua.aborted ? "stopped" : cua.enabled ? "enabled" : "disabled"}</strong></div><div class="desk-bar"><button type="button" class="button secondary" id="deskCuaToggleBtn">${esc(tr(cua.enabled ? "cuaDisable" : "cuaEnable"))}</button><button type="button" class="button secondary" id="deskCuaStopBtn">${esc(tr("cuaStop"))}</button></div></div>`
      : "";
    desktopEl.innerHTML =
      `<div class="desk-col"><h3>Activity Memory</h3><div class="desk-row"><span>Capture</span><strong>${memory.paused ? "paused (opt-in)" : "active"}</strong></div><div class="desk-row"><span>Capture driver</span><small>${esc(memory.driverStatus)}</small></div><div class="desk-row"><span>Blocked apps</span><small>${esc(memory.blockedApps.join(", "))}</small></div><div class="desk-row"><span>Observations</span><strong>${memory.observations.length}</strong></div></div>` +
      `<div class="desk-col"><h3>Scribe (Offline)</h3>${scribeHtml}</div>` +
      `<div class="desk-col"><h3>Clipboard (${clipboard.retentionDays}d · ${esc(clipboard.driverStatus)})</h3>${clipHtml || '<p class="dialog-copy">No clipboard items stored.</p>'}</div>` +
      cuaHtml;
    byId("deskCuaToggleBtn")?.addEventListener("click", async () => {
      await api("/api/desktop/cua/enable", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: !(desk.desktop?.cua?.enabled ?? false) }),
      });
      await refreshDesk();
    });
    byId("deskCuaStopBtn")?.addEventListener("click", async () => {
      await api("/api/desktop/cua/stop", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "Owner emergency stop from Desk" }),
      });
      await refreshDesk();
    });
  }

  const enginesEl = byId("deskEnginesContent");
  if (enginesEl && desk.engines) {
    const { engines, license, activity } = desk.engines;
    const engHtml = engines.engines
      .map((e) => `<div class="desk-row"><span><strong>${esc(e.kind)}</strong></span><small>${esc(e.state)}</small></div>`)
      .join("");
    const actHtml = activity
      .slice(0, 10)
      .map((a) => `<div class="desk-row"><span><strong>${esc(a.agentId)}</strong> · ${esc(a.action)}</span><small>${esc(a.summary)}</small></div>`)
      .join("");
    enginesEl.innerHTML =
      `<div class="desk-col"><h3>Local Engines</h3>${engHtml}</div>` +
      `<div class="desk-col"><h3>License &amp; Privacy</h3><div class="desk-row"><span>License</span><strong>${esc(license.productLicense)}</strong></div><div class="desk-row"><span>Pro gating</span><strong>${license.proGating ? "enabled" : "none (open)"}</strong></div><div class="desk-row"><span>AGPL compliance</span><strong>${license.compliant ? "pass" : "violation"}</strong></div></div>` +
      `<div class="desk-col"><h3>AI Activity Log (${activity.length})</h3>${actHtml || '<p class="dialog-copy">No AI activity logged yet.</p>'}</div>`;
  }

  const voiceEl = byId("deskVoiceContent");
  const voiceToggle = byId("deskVoiceToggle");
  const voiceInd = byId("deskVoiceIndicator");
  if (voiceEl && desk.voice) {
    const st = desk.voice.status;
    if (voiceToggle) voiceToggle.textContent = tr(st.enabled ? "voiceOn" : "voiceOff");
    if (voiceInd) voiceInd.textContent = `${st.enabled ? "on" : "off"} · ${st.recognizer} · wake: ${st.wake}`;
    const libHtml = desk.voice.library
      .map((e) => `<div class="desk-row"><span><strong>${esc(e.name)}</strong> (${esc(e.source)})</span><small>${esc(e.text.slice(0, 60))}</small></div>`)
      .join("");
    voiceEl.innerHTML =
      `<div class="desk-col"><h3>Voice Status</h3><div class="desk-row"><span>Enabled</span><strong>${st.enabled ? "yes" : "no (off by default)"}</strong></div><div class="desk-row"><span>Recognizer</span><small>${esc(st.recognizer)}</small></div><div class="desk-row"><span>Wake detector</span><small>${esc(st.wakeDetector)}</small></div><div class="desk-row"><span>Audio policy</span><small>${esc(st.audioPolicy)}</small></div></div>` +
      `<div class="desk-col"><h3>Recordings Library (${desk.voice.library.length})</h3>${libHtml || '<p class="dialog-copy">No recordings yet.</p>'}</div>`;
  }

  const mediaEl = byId("deskMediaContent");
  if (mediaEl && desk.media) {
    const st = desk.media.status;
    const prevHtml = desk.mediaPreview
      ? `<div class="desk-row"><span><strong>${esc(desk.mediaPreview.title)}</strong> · ${desk.mediaPreview.shotCount} shots</span><small>${esc(desk.mediaPreview.note)}</small></div>`
      : `<p class="dialog-copy">Preview a story script before rendering.</p>`;
    const qHtml = desk.media.queue
      .map((j) => `<div class="desk-row"><span><strong>${esc(j.title)}</strong> · ${esc(j.status)}</span><small>${esc(j.waiting ?? (j.hasCredential ? "credential ready" : `${j.shots} shots`))}</small></div>`)
      .join("");
    mediaEl.innerHTML =
      `<div class="desk-col"><h3>Media Executor</h3><div class="desk-row"><span>Executor</span><small>${esc(st.executor)}</small></div><div class="desk-row"><span>Verifier</span><small>${esc(st.verifier)}</small></div><div class="desk-row"><span>Remote render</span><small>${st.allowRemote ? "allowed" : "off"}</small></div></div>` +
      `<div class="desk-col"><h3>Storyboard Preview</h3>${prevHtml}</div>` +
      `<div class="desk-col"><h3>Render Queue (${desk.media.queue.length})</h3>${qHtml || '<p class="dialog-copy">Render queue is empty.</p>'}</div>`;
  }

  const integrationsEl = byId("deskIntegrationsContent");
  if (integrationsEl && desk.integrations) {
    const connHtml = desk.integrations.connections
      .map((c) => `<div class="desk-row"><span><strong>${esc(c.provider)}</strong></span><small>${c.connected ? "connected" : "not_connected"}</small></div>`)
      .join("");
    const confHtml = desk.integrations.pendingConfirmations
      .map((p) => `<div class="desk-row"><span><strong>${esc(p.provider)}</strong> → ${esc(p.to)} · ${esc(p.subject)}</span><button type="button" class="button primary" data-confirm-send="${esc(p.id)}">Confirm send</button></div>`)
      .join("");
    integrationsEl.innerHTML =
      `<div class="desk-col"><h3>Mail &amp; Calendar Connectors</h3>${connHtml}</div>` +
      `<div class="desk-col"><h3>Outbound Confirmations (${desk.integrations.pendingConfirmations.length})</h3>${confHtml || '<p class="dialog-copy">No pending outbound confirmations.</p>'}</div>`;
    integrationsEl.querySelectorAll<HTMLButtonElement>("[data-confirm-send]").forEach((btn) => {
      btn.onclick = async () => {
        await api(`/api/integrations/confirm/${encodeURIComponent(btn.dataset.confirmSend!)}`, { method: "POST" });
        await refreshDesk();
      };
    });
  }
}

export function wireSlice6Ui(): void {
  const nav = byId("navDesk");
  const view = byId("deskView");
  if (!nav || !view) return;

  nav.addEventListener("click", () => {
    ["main.shell", "#chatView", "#approvalsView", "#brainView", "#updaterView"].forEach((s) =>
      document.querySelector(s)?.classList.add("hidden"),
    );
    view.classList.remove("hidden");
    document.querySelectorAll(".shell-nav .nav-tab").forEach((el) => el.classList.remove("active"));
    nav.classList.add("active");
    void refreshDesk();
  });
  ["navWorkspaces", "navChat", "navApprovals", "navBrain", "navUpdater"].forEach((id) =>
    byId(id)?.addEventListener("click", () => {
      view.classList.add("hidden");
      nav.classList.remove("active");
    }),
  );

  byId("deskTabBoard")?.addEventListener("click", () => { desk.tab = "board"; renderDesk(); });
  byId("deskTabCrew")?.addEventListener("click", () => { desk.tab = "crew"; renderDesk(); });
  byId("deskTabTerminal")?.addEventListener("click", () => { desk.tab = "terminal"; renderDesk(); });
  byId("deskTabWidgets")?.addEventListener("click", () => { desk.tab = "widgets"; renderDesk(); });
  byId("deskTabMarketplace")?.addEventListener("click", () => { desk.tab = "marketplace"; renderDesk(); });
  byId("deskTabDevices")?.addEventListener("click", () => { desk.tab = "devices"; renderDesk(); });
  byId("deskTabBusiness")?.addEventListener("click", () => { desk.tab = "business"; renderDesk(); });
  byId("deskTabMissions")?.addEventListener("click", () => { desk.tab = "missions"; renderDesk(); });
  byId("deskTabDesktop")?.addEventListener("click", () => { desk.tab = "desktop"; renderDesk(); });
  byId("deskTabEngines")?.addEventListener("click", () => { desk.tab = "engines"; renderDesk(); });
  byId("deskTabVoice")?.addEventListener("click", () => { desk.tab = "voice"; renderDesk(); });
  byId("deskTabMedia")?.addEventListener("click", () => { desk.tab = "media"; renderDesk(); });
  byId("deskTabIntegrations")?.addEventListener("click", () => { desk.tab = "integrations"; renderDesk(); });

  byId("deskVoiceToggle")?.addEventListener("click", async () => {
    const nextEnabled = !(desk.voice?.status.enabled ?? false);
    await api("/api/voice/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: nextEnabled }),
    });
    await refreshDesk();
  });

  byId("deskMediaPreviewBtn")?.addEventListener("click", async () => {
    const name = byId<HTMLInputElement>("deskMediaCharName")?.value.trim() || "Mira";
    const look = byId<HTMLInputElement>("deskMediaCharLook")?.value.trim() || "yellow raincoat";
    const script = byId<HTMLInputElement>("deskMediaScript")?.value.trim() || "";
    if (!script) return;
    const res = await api<{ preview: NonNullable<typeof desk.mediaPreview> }>("/api/media/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ script, character: { name, look } }),
    });
    desk.mediaPreview = res.preview;
    renderDesk();
  });

  byId("deskMemoryToggle")?.addEventListener("click", async () => {
    const nextPaused = !(desk.desktop?.memory.paused ?? true);
    await api("/api/desktop/memory/pause", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paused: nextPaused }),
    });
    await refreshDesk();
  });

  byId("deskScribeCheck")?.addEventListener("click", async () => {
    const input = byId<HTMLInputElement>("deskScribeInput");
    if (!input?.value.trim()) return;
    const res = await api<{ suggestions: Array<{ original: string; replacement: string; reason: string }> }>(
      "/api/desktop/scribe/check",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: input.value }),
      },
    );
    desk.scribeSuggestions = res.suggestions;
    renderDesk();
  });

  byId("deskCreateMission")?.addEventListener("click", async () => {
    const input = byId<HTMLInputElement>("deskMissionObjective");
    if (!input?.value.trim()) return;
    await api("/api/missions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ objective: input.value.trim() }),
    });
    input.value = "";
    await refreshDesk();
  });

  byId("deskOmarchyInstall")?.addEventListener("click", async () => {
    await api("/api/omarchy/install", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await refreshDesk();
  });
  byId("deskOmarchyRemove")?.addEventListener("click", async () => {
    await api("/api/omarchy/remove", { method: "POST" });
    await refreshDesk();
  });

  byId<HTMLInputElement>("deskMarketSearch")?.addEventListener("input", (e) => {
    desk.marketQuery = (e.currentTarget as HTMLInputElement).value;
    void refreshDesk();
  });

  byId("deskPairDevice")?.addEventListener("click", async () => {
    const res = await api<{ pairing: { code: string; expiresAt: string } }>("/api/devices/pairings", { method: "POST" });
    desk.pairingCode = `Code: ${res.pairing.code}`;
    renderDesk();
  });

  byId("deskAddTask")?.addEventListener("click", async () => {
    const input = byId<HTMLInputElement>("deskTaskInput");
    if (!input?.value.trim()) return;
    await api("/api/board/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: input.value.trim() }),
    });
    input.value = "";
    await refreshDesk();
  });

  byId("deskHireBtn")?.addEventListener("click", async () => {
    const nameEl = byId<HTMLInputElement>("deskCrewName");
    const roleEl = byId<HTMLSelectElement>("deskCrewRole");
    if (!nameEl?.value.trim()) return;
    await api("/api/crew/hire", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: nameEl.value.trim(), roleId: roleEl?.value || "builder" }),
    });
    nameEl.value = "";
    await refreshDesk();
  });

  document.querySelectorAll<HTMLButtonElement>("[data-term-placement]").forEach((btn) => {
    btn.onclick = async () => {
      await api("/api/terminal/layout", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ placement: btn.dataset.termPlacement }),
      });
      await refreshDesk();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-term-split]").forEach((btn) => {
    btn.onclick = async () => {
      await api("/api/terminal/layout", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ split: Number(btn.dataset.termSplit) }),
      });
      await refreshDesk();
    };
  });
  byId("termExitSplit")?.addEventListener("click", async () => {
    await api("/api/terminal/layout", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ exitSplit: true }),
    });
    await refreshDesk();
  });
  byId("termSendBtn")?.addEventListener("click", async () => {
    const input = byId<HTMLInputElement>("termCmdInput");
    const sid = desk.terminal?.paneSessionIds[0];
    if (!input?.value.trim() || !sid) return;
    await api(`/api/terminal/sessions/${encodeURIComponent(sid)}/write`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `$ ${input.value.trim()}` }),
    });
    input.value = "";
    await refreshDesk();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !view.classList.contains("hidden") && desk.tab === "terminal" && (desk.terminal?.split ?? 1) > 1) {
      void api("/api/terminal/layout", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ exitSplit: true }),
      }).then(refreshDesk);
    }
  });
  byId("deskInstallSkill")?.addEventListener("click", async () => {
    const cat = byId<HTMLInputElement>("deskSkillCat");
    const slug = byId<HTMLInputElement>("deskSkillSlug");
    const content = byId<HTMLInputElement>("deskSkillContent");
    if (!cat?.value.trim() || !slug?.value.trim() || !content?.value.trim()) return;
    await api("/api/skills/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        category: cat.value.trim(),
        slug: slug.value.trim(),
        content: content.value.trim(),
      }),
    });
    cat.value = "";
    slug.value = "";
    content.value = "";
    await refreshDesk();
  });
  byId("language")?.addEventListener("click", () => setTimeout(renderDesk, 0));
}

wireSlice6Ui();
