type OpLang = "en" | "pl";
type OpTab = "vault" | "jobs" | "mcp" | "diff";

interface SkillSummary {
  id: string;
  title: string;
  trigger: string;
  risk: "read" | "write" | "exec";
  tokenCost: number;
}

interface SkillGroupSummary {
  group: string;
  count: number;
  skills: SkillSummary[];
}

interface SkillEntry extends SkillSummary {
  group: string;
  tags: string[];
  body: string;
  source?: string;
}

interface SkillRouteResponse {
  ok: boolean;
  matched?: SkillEntry[];
  skippedAlreadyLoaded?: string[];
  totalTokens?: number;
  error?: string;
  detail?: string;
}

interface ScheduledJob {
  id: string;
  name: string;
  schedule: string;
  intervalMs: number;
  prompt: string;
  connectorId: string | null;
  enabled: boolean;
  budgetTokens: number;
  lastRunAt: string | null;
  lastStatus: string;
  lastSummary: string | null;
}

interface JobRunRecord {
  id: string;
  jobId: string;
  connectorId: string | null;
  status: string;
  summary: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

interface McpServerConfig {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  envKeys?: string[];
  enabled: boolean;
  allowedConnectors: string[] | "*";
}

interface DiffFileSummary {
  path: string;
  status: "modified" | "added" | "deleted" | "untracked";
  additions: number;
  deletions: number;
}

const opCopy: Record<OpLang, Record<string, string>> = {
  en: {
    tabVault: "Skill Vault",
    tabJobs: "Automations",
    tabMcp: "MCP Servers",
    tabDiff: "Diff Review",
    vaultRouterTitle: "INTENT ROUTER TEST",
    vaultIntentPlaceholder: "Test intent (e.g. verify security audit)…",
    vaultSessionPlaceholder: "Session ID",
    vaultRouteBtn: "Route intent",
    vaultNewSession: "New session",
    vaultRegisterToggle: "+ Register Skill",
    vaultRegisterSubmit: "Register skill",
    vaultGroupsTitle: "GROUPED SKILL INDEX",
    vaultEmpty: "No skills registered yet.",
    vaultMatched: "Matched skills",
    vaultTokens: "Token cost",
    vaultSkipped: "Skipped (already loaded in session)",
    vaultNoMatch: "No matching skills for this intent.",
    vaultRegistered: "Skill registered.",
    jobsFormTitle: "+ NEW AUTOMATION",
    jobsCreateBtn: "Add automation",
    jobsListTitle: "SCHEDULED AUTOMATIONS",
    jobsRunsTitle: "RECENT RUN HISTORY",
    jobsEmpty: "No scheduled automations yet.",
    jobsRunsEmpty: "No runs recorded yet.",
    jobsRunNow: "Run now",
    jobsHistory: "History",
    jobsPrimary: "Primary",
    jobsCreated: "Automation created.",
    jobsRan: "Automation executed.",
    mcpFormTitle: "+ ADD MCP SERVER",
    mcpAddBtn: "Add MCP server",
    mcpListTitle: "EXTERNAL MCP SERVERS",
    mcpEmpty: "No external MCP servers configured.",
    mcpAdded: "MCP server added.",
    diffListTitle: "WORKSPACE CHANGES",
    diffRefresh: "Refresh",
    diffEmpty: "Working tree is clean.",
    diffSelectPrompt: "Select a changed file to inspect its patch.",
    diffAccept: "Accept",
    diffRevert: "Revert",
    diffAccepted: "File change accepted (staged).",
    diffReverted: "File change reverted.",
    enable: "Enable",
    disable: "Disable",
    enabled: "enabled",
    disabled: "disabled",
    remove: "Remove",
    deleteBtn: "Delete",
    requestFailed: "Request failed",
  },
  pl: {
    tabVault: "Skarbiec Umiejętności",
    tabJobs: "Automatyzacje",
    tabMcp: "Serwery MCP",
    tabDiff: "Przegląd zmian",
    vaultRouterTitle: "TEST ROUTERA INTENCJI",
    vaultIntentPlaceholder: "Testuj intencję (np. verify security audit)…",
    vaultSessionPlaceholder: "ID sesji",
    vaultRouteBtn: "Dopasuj",
    vaultNewSession: "Nowa sesja",
    vaultRegisterToggle: "+ Zarejestruj umiejętność",
    vaultRegisterSubmit: "Zarejestruj",
    vaultGroupsTitle: "INDEKS GRUP UMIEJĘTNOŚCI",
    vaultEmpty: "Brak zarejestrowanych umiejętności.",
    vaultMatched: "Dopasowane umiejętności",
    vaultTokens: "Koszt tokenów",
    vaultSkipped: "Pominięte (już załadowane w sesji)",
    vaultNoMatch: "Brak dopasowanych umiejętności dla tej intencji.",
    vaultRegistered: "Zarejestrowano umiejętność.",
    jobsFormTitle: "+ NOWA AUTOMATYZACJA",
    jobsCreateBtn: "Dodaj automatyzację",
    jobsListTitle: "ZAPLANOWANE AUTOMATYZACJE",
    jobsRunsTitle: "OSTATNIE URUCHOMIENIA",
    jobsEmpty: "Brak zaplanowanych automatyzacji.",
    jobsRunsEmpty: "Brak zapisanych uruchomień.",
    jobsRunNow: "Uruchom teraz",
    jobsHistory: "Historia",
    jobsPrimary: "Główny",
    jobsCreated: "Utworzono automatyzację.",
    jobsRan: "Uruchomiono automatyzację.",
    mcpFormTitle: "+ DODAJ SERWER MCP",
    mcpAddBtn: "Dodaj serwer MCP",
    mcpListTitle: "ZEWNĘTRZNE SERWERY MCP",
    mcpEmpty: "Brak skonfigurowanych serwerów MCP.",
    mcpAdded: "Dodano serwer MCP.",
    diffListTitle: "ZMIANY W OBSZARZE ROBOCZYM",
    diffRefresh: "Odśwież",
    diffEmpty: "Brak oczekujących zmian.",
    diffSelectPrompt: "Wybierz zmieniony plik, aby zobaczyć różnice.",
    diffAccept: "Akceptuj",
    diffRevert: "Cofnij",
    diffAccepted: "Zmiana zaakceptowana (staged).",
    diffReverted: "Zmiana cofnięta.",
    enable: "Włącz",
    disable: "Wyłącz",
    enabled: "włączony",
    disabled: "wyłączony",
    remove: "Usuń",
    deleteBtn: "Usuń",
    requestFailed: "Żądanie nie powiodło się",
  },
};

function opLang(): OpLang {
  return typeof document !== "undefined" && document.documentElement.lang === "pl" ? "pl" : "en";
}

function t(key: string): string {
  return opCopy[opLang()][key] ?? key;
}

function esc(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]!));
}

function byId<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, data };
}

const OP_TAB_IDS: Record<OpTab, { tabId: string; paneId: string }> = {
  vault: { tabId: "deskTabVault", paneId: "deskVaultPane" },
  jobs: { tabId: "deskTabJobs", paneId: "deskJobsPane" },
  mcp: { tabId: "deskTabMcp", paneId: "deskMcpPane" },
  diff: { tabId: "deskTabDiff", paneId: "deskDiffPane" },
};

export function wireOperatorUi(): void {
  if (typeof document === "undefined") return;
  const deskView = byId("deskView");
  if (!deskView) return;

  let activeTab: OpTab | null = null;
  let sessionCounter = 1;
  let vaultGroups: SkillGroupSummary[] = [];
  let lastRouteResult: SkillRouteResponse | null = null;
  let jobs: ScheduledJob[] = [];
  let selectedJobId: string | null = null;
  let jobRuns: JobRunRecord[] = [];
  let mcpServers: McpServerConfig[] = [];
  let diffChanges: DiffFileSummary[] = [];
  let selectedDiffPath: string | null = null;
  let selectedDiffPatch = "";

  const setText = (id: string, text: string) => {
    const el = byId(id);
    if (el) (el.querySelector("span") ?? el).textContent = text;
  };

  const updateStaticLabels = () => {
    setText("deskTabVault", t("tabVault"));
    setText("deskTabJobs", t("tabJobs"));
    setText("deskTabMcp", t("tabMcp"));
    setText("deskTabDiff", t("tabDiff"));
    setText("vaultRouterHeading", t("vaultRouterTitle"));
    setText("vaultRouteBtn", t("vaultRouteBtn"));
    setText("vaultRouteNewSession", t("vaultNewSession"));
    setText("vaultRegisterSummary", t("vaultRegisterToggle"));
    setText("vaultRegisterSubmit", t("vaultRegisterSubmit"));
    setText("vaultGroupsHeading", t("vaultGroupsTitle"));
    setText("jobsFormHeading", t("jobsFormTitle"));
    setText("jobCreateSubmit", t("jobsCreateBtn"));
    setText("jobsListHeading", t("jobsListTitle"));
    setText("jobsRunsHeading", t("jobsRunsTitle"));
    setText("mcpFormHeading", t("mcpFormTitle"));
    setText("mcpAddSubmit", t("mcpAddBtn"));
    setText("mcpListHeading", t("mcpListTitle"));
    setText("diffListHeading", t("diffListTitle"));
    setText("diffRefreshBtn", t("diffRefresh"));
    setText("diffAcceptBtn", t("diffAccept"));
    setText("diffRevertBtn", t("diffRevert"));

    const intentInput = byId<HTMLInputElement>("vaultRouteIntent");
    if (intentInput) intentInput.placeholder = t("vaultIntentPlaceholder");
    const sessionInput = byId<HTMLInputElement>("vaultRouteSession");
    if (sessionInput) sessionInput.placeholder = t("vaultSessionPlaceholder");
  };

  const hideOperatorPanes = () => {
    (Object.keys(OP_TAB_IDS) as OpTab[]).forEach((k) => {
      byId(OP_TAB_IDS[k].tabId)?.classList.remove("active");
      byId(OP_TAB_IDS[k].paneId)?.classList.add("hidden");
    });
  };

  const showOperatorTab = (tab: OpTab) => {
    activeTab = tab;
    deskView.querySelectorAll<HTMLButtonElement>(".desk-subnav button").forEach((btn) => {
      btn.classList.remove("active");
    });
    deskView.querySelectorAll<HTMLElement>(":scope > .chat-panel").forEach((pane) => {
      pane.classList.add("hidden");
    });
    const entry = OP_TAB_IDS[tab];
    byId(entry.tabId)?.classList.add("active");
    byId(entry.paneId)?.classList.remove("hidden");
  };

  // ── Skill Vault ──────────────────────────────────────────────────────────

  const renderVaultRouteResult = () => {
    const out = byId("vaultRouteOutput");
    if (!out) return;
    if (!lastRouteResult) {
      out.innerHTML = "";
      return;
    }
    const matched = lastRouteResult.matched ?? [];
    const skipped = lastRouteResult.skippedAlreadyLoaded ?? [];
    const totalTokens = lastRouteResult.totalTokens ?? 0;

    const matchedHtml = matched.length
      ? matched
          .map(
            (s) =>
              `<div class="op-row" data-vault-matched="${esc(s.id)}"><div><strong>${esc(s.title)}</strong> <small>(${esc(s.id)} · ${esc(s.group)} · ${esc(s.risk)} · ${s.tokenCost} tok)</small><div class="dialog-copy">${esc(s.body)}</div></div></div>`,
          )
          .join("")
      : `<p class="dialog-copy">${esc(t("vaultNoMatch"))}</p>`;

    const skippedHtml = skipped.length
      ? `<div class="op-meta-line" data-vault-skipped="true"><strong>${esc(t("vaultSkipped"))}:</strong> ${esc(skipped.join(", "))}</div>`
      : "";

    out.innerHTML =
      `<div class="op-route-summary"><span>${esc(t("vaultMatched"))}: <strong>${matched.length}</strong></span><span>${esc(t("vaultTokens"))}: <strong>${totalTokens}</strong></span></div>` +
      skippedHtml +
      `<div class="op-list">${matchedHtml}</div>`;
  };

  const renderVaultGroups = () => {
    const container = byId("vaultGroupsContent");
    if (!container) return;
    if (!vaultGroups.length) {
      container.innerHTML = `<p class="dialog-copy">${esc(t("vaultEmpty"))}</p>`;
      return;
    }
    container.innerHTML = vaultGroups
      .map(
        (g) =>
          `<div class="desk-col" data-vault-group="${esc(g.group)}">` +
          `<h3>${esc(g.group)} (${g.count})</h3>` +
          g.skills
            .map(
              (s) =>
                `<div class="desk-row" data-vault-skill="${esc(s.id)}">` +
                `<div><strong>${esc(s.title)}</strong><div class="op-sub">${esc(s.id)} · ${esc(s.trigger)}</div></div>` +
                `<span class="op-pill">${esc(s.risk)} · ${s.tokenCost}t</span>` +
                `</div>`,
            )
            .join("") +
          `</div>`,
      )
      .join("");
  };

  const loadVault = async () => {
    const res = await reqJson<{ ok?: boolean; groups?: SkillGroupSummary[] }>("/api/harness/vault/groups");
    if (res.ok && Array.isArray(res.data.groups)) {
      vaultGroups = res.data.groups;
      renderVaultGroups();
    }
    renderVaultRouteResult();
  };

  // ── Automations ──────────────────────────────────────────────────────────

  const renderJobRuns = () => {
    const el = byId("jobsRunsContent");
    if (!el) return;
    if (!jobRuns.length) {
      el.innerHTML = `<p class="dialog-copy">${esc(t("jobsRunsEmpty"))}</p>`;
      return;
    }
    el.innerHTML = jobRuns
      .slice(-10)
      .reverse()
      .map(
        (r) =>
          `<div class="desk-row" data-job-run="${esc(r.id)}">` +
          `<div><strong>${esc(r.status)}</strong> · ${esc(r.connectorId ?? t("jobsPrimary"))}<div class="op-sub">${esc(r.summary)}</div></div>` +
          `<small>${esc(r.finishedAt)}</small>` +
          `</div>`,
      )
      .join("");
  };

  const loadJobRuns = async (jobId: string) => {
    selectedJobId = jobId;
    const res = await reqJson<{ ok?: boolean; runs?: JobRunRecord[] }>(
      `/api/harness/jobs/${encodeURIComponent(jobId)}/runs`,
    );
    jobRuns = res.ok && Array.isArray(res.data.runs) ? res.data.runs : [];
    renderJobRuns();
  };

  const renderJobs = () => {
    const el = byId("jobsListContent");
    if (!el) return;
    if (!jobs.length) {
      el.innerHTML = `<p class="dialog-copy">${esc(t("jobsEmpty"))}</p>`;
      return;
    }
    el.innerHTML = jobs
      .map(
        (job) =>
          `<div class="op-card" data-job-card="${esc(job.id)}">` +
          `<div class="op-card-main">` +
          `<div><strong>${esc(job.name)}</strong> <span class="op-pill">${esc(job.enabled ? t("enabled") : t("disabled"))}</span></div>` +
          `<div class="op-sub">${esc(job.schedule)} · ${job.intervalMs}ms · ${esc(job.connectorId ?? t("jobsPrimary"))} · ${esc(job.lastStatus)}</div>` +
          `<div class="dialog-copy">${esc(job.prompt)}</div>` +
          (job.lastSummary ? `<div class="op-sub">${esc(job.lastSummary)}</div>` : "") +
          `</div>` +
          `<div class="op-card-actions">` +
          `<button type="button" class="button primary" data-job-run-now="${esc(job.id)}">${esc(t("jobsRunNow"))}</button>` +
          `<button type="button" class="button secondary" data-job-toggle="${esc(job.id)}" data-next-enabled="${!job.enabled}">${esc(job.enabled ? t("disable") : t("enable"))}</button>` +
          `<button type="button" class="button secondary" data-job-history="${esc(job.id)}">${esc(t("jobsHistory"))}</button>` +
          `<button type="button" class="button secondary danger-btn" data-job-delete="${esc(job.id)}">${esc(t("deleteBtn"))}</button>` +
          `</div>` +
          `</div>`,
      )
      .join("");

    el.querySelectorAll<HTMLButtonElement>("[data-job-run-now]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.jobRunNow!;
        const res = await reqJson<{ ok?: boolean; error?: string }>(`/api/harness/jobs/${encodeURIComponent(id)}/run`, {
          method: "POST",
        });
        setText("jobsStatus", res.ok ? t("jobsRan") : `${t("requestFailed")}: ${res.data.error ?? res.status}`);
        await loadJobs();
        await loadJobRuns(id);
      };
    });
    el.querySelectorAll<HTMLButtonElement>("[data-job-toggle]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.jobToggle!;
        const nextEnabled = btn.dataset.nextEnabled === "true";
        await reqJson(`/api/harness/jobs/${encodeURIComponent(id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: nextEnabled }),
        });
        await loadJobs();
      };
    });
    el.querySelectorAll<HTMLButtonElement>("[data-job-history]").forEach((btn) => {
      btn.onclick = async () => {
        await loadJobRuns(btn.dataset.jobHistory!);
      };
    });
    el.querySelectorAll<HTMLButtonElement>("[data-job-delete]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.jobDelete!;
        await reqJson(`/api/harness/jobs/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (selectedJobId === id) {
          selectedJobId = null;
          jobRuns = [];
          renderJobRuns();
        }
        await loadJobs();
      };
    });
  };

  const loadJobs = async () => {
    const res = await reqJson<{ ok?: boolean; jobs?: ScheduledJob[] }>("/api/harness/jobs");
    if (res.ok && Array.isArray(res.data.jobs)) {
      jobs = res.data.jobs;
      renderJobs();
      if (selectedJobId && jobs.some((j) => j.id === selectedJobId)) {
        await loadJobRuns(selectedJobId);
      } else {
        renderJobRuns();
      }
    }
  };

  // ── MCP Servers ──────────────────────────────────────────────────────────

  const renderMcpServers = () => {
    const el = byId("mcpListContent");
    if (!el) return;
    if (!mcpServers.length) {
      el.innerHTML = `<p class="dialog-copy">${esc(t("mcpEmpty"))}</p>`;
      return;
    }
    el.innerHTML = mcpServers
      .map((s) => {
        const target = s.transport === "http" ? s.url ?? "" : [s.command ?? "", ...(s.args ?? [])].join(" ").trim();
        const envText = s.envKeys?.length ? ` · env: ${s.envKeys.join(", ")}` : "";
        return (
          `<div class="op-card" data-mcp-card="${esc(s.id)}">` +
          `<div class="op-card-main">` +
          `<div><strong>${esc(s.name)}</strong> <span class="op-pill">${esc(s.transport)}</span> <span class="op-pill">${esc(s.enabled ? t("enabled") : t("disabled"))}</span></div>` +
          `<div class="op-sub">${esc(s.id)} · ${esc(target)}${esc(envText)}</div>` +
          `</div>` +
          `<div class="op-card-actions">` +
          `<button type="button" class="button secondary" data-mcp-toggle="${esc(s.id)}" data-next-enabled="${!s.enabled}">${esc(s.enabled ? t("disable") : t("enable"))}</button>` +
          `<button type="button" class="button secondary danger-btn" data-mcp-remove="${esc(s.id)}">${esc(t("remove"))}</button>` +
          `</div>` +
          `</div>`
        );
      })
      .join("");

    el.querySelectorAll<HTMLButtonElement>("[data-mcp-toggle]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.mcpToggle!;
        const nextEnabled = btn.dataset.nextEnabled === "true";
        await reqJson(`/api/mcp/servers/${encodeURIComponent(id)}/enabled`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: nextEnabled }),
        });
        await loadMcpServers();
      };
    });
    el.querySelectorAll<HTMLButtonElement>("[data-mcp-remove]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.mcpRemove!;
        await reqJson(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: "DELETE" });
        await loadMcpServers();
      };
    });
  };

  const loadMcpServers = async () => {
    const res = await reqJson<{ ok?: boolean; servers?: McpServerConfig[] }>("/api/mcp/servers");
    if (res.ok && Array.isArray(res.data.servers)) {
      mcpServers = res.data.servers;
      renderMcpServers();
    }
  };

  const syncMcpTransportFields = () => {
    const transport = byId<HTMLSelectElement>("mcpTransport")?.value ?? "http";
    const cmdWrap = byId("mcpCommandWrap");
    const urlWrap = byId("mcpUrlWrap");
    cmdWrap?.classList.toggle("hidden", transport !== "stdio");
    urlWrap?.classList.toggle("hidden", transport !== "http");
  };

  // ── Diff Review ──────────────────────────────────────────────────────────

  const renderDiffPatch = () => {
    const titleEl = byId("diffSelectedPath");
    const preEl = byId("diffPatchPre");
    const acceptBtn = byId<HTMLButtonElement>("diffAcceptBtn");
    const revertBtn = byId<HTMLButtonElement>("diffRevertBtn");
    if (titleEl) titleEl.textContent = selectedDiffPath ?? t("diffSelectPrompt");
    if (preEl) preEl.textContent = selectedDiffPath ? selectedDiffPatch : "";
    if (acceptBtn) acceptBtn.disabled = !selectedDiffPath;
    if (revertBtn) revertBtn.disabled = !selectedDiffPath;
  };

  const loadDiffFile = async (relPath: string) => {
    selectedDiffPath = relPath;
    const res = await reqJson<{ ok?: boolean; patch?: string; error?: string }>(
      `/api/diff/file?path=${encodeURIComponent(relPath)}`,
    );
    selectedDiffPatch = res.ok && typeof res.data.patch === "string"
      ? res.data.patch
      : `${t("requestFailed")}: ${res.data.error ?? res.status}`;
    renderDiffChanges();
    renderDiffPatch();
  };

  const renderDiffChanges = () => {
    const listEl = byId("diffChangesList");
    if (!listEl) return;
    if (!diffChanges.length) {
      listEl.innerHTML = `<p class="dialog-copy">${esc(t("diffEmpty"))}</p>`;
      return;
    }
    listEl.innerHTML = diffChanges
      .map(
        (c) =>
          `<button type="button" class="op-diff-file${selectedDiffPath === c.path ? " active" : ""}" data-diff-path="${esc(c.path)}">` +
          `<span class="op-diff-name">${esc(c.path)}</span>` +
          `<span class="op-diff-stats"><span class="op-pill">${esc(c.status)}</span> +${c.additions} / -${c.deletions}</span>` +
          `</button>`,
      )
      .join("");
    listEl.querySelectorAll<HTMLButtonElement>("[data-diff-path]").forEach((btn) => {
      btn.onclick = () => {
        void loadDiffFile(btn.dataset.diffPath!);
      };
    });
  };

  const loadDiffChanges = async () => {
    const res = await reqJson<{ ok?: boolean; changes?: DiffFileSummary[]; error?: string }>("/api/diff/changes");
    if (res.ok && Array.isArray(res.data.changes)) {
      diffChanges = res.data.changes;
      if (selectedDiffPath && !diffChanges.some((c) => c.path === selectedDiffPath)) {
        selectedDiffPath = null;
        selectedDiffPatch = "";
      }
      renderDiffChanges();
      renderDiffPatch();
    } else {
      setText("diffStatus", `${t("requestFailed")}: ${res.data.error ?? res.status}`);
    }
  };

  const renderActive = () => {
    if (activeTab === "vault") {
      renderVaultGroups();
      renderVaultRouteResult();
    } else if (activeTab === "jobs") {
      renderJobs();
      renderJobRuns();
    } else if (activeTab === "mcp") {
      renderMcpServers();
    } else if (activeTab === "diff") {
      renderDiffChanges();
      renderDiffPatch();
    }
  };

  // ── Event wiring ─────────────────────────────────────────────────────────

  const opTabButtons = new Set(Object.values(OP_TAB_IDS).map((x) => x.tabId));

  deskView.querySelectorAll<HTMLButtonElement>(".desk-subnav button").forEach((btn) => {
    if (!opTabButtons.has(btn.id)) {
      btn.addEventListener("click", () => {
        activeTab = null;
        hideOperatorPanes();
      });
    }
  });

  byId("navDesk")?.addEventListener("click", () => {
    activeTab = null;
    hideOperatorPanes();
  });

  byId("deskTabVault")?.addEventListener("click", () => {
    showOperatorTab("vault");
    void loadVault();
  });
  byId("deskTabJobs")?.addEventListener("click", () => {
    showOperatorTab("jobs");
    void loadJobs();
  });
  byId("deskTabMcp")?.addEventListener("click", () => {
    showOperatorTab("mcp");
    syncMcpTransportFields();
    void loadMcpServers();
  });
  byId("deskTabDiff")?.addEventListener("click", () => {
    showOperatorTab("diff");
    void loadDiffChanges();
  });

  byId("vaultRouteBtn")?.addEventListener("click", async () => {
    const intent = byId<HTMLInputElement>("vaultRouteIntent")?.value.trim() ?? "";
    const sessionId = byId<HTMLInputElement>("vaultRouteSession")?.value.trim() || undefined;
    if (!intent) return;
    const res = await reqJson<SkillRouteResponse>("/api/harness/vault/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ intent, ...(sessionId ? { sessionId } : {}) }),
    });
    if (res.ok) {
      lastRouteResult = res.data;
      setText("vaultStatus", "");
      renderVaultRouteResult();
    } else {
      setText("vaultStatus", `${t("requestFailed")}: ${res.data.error ?? res.status}`);
    }
  });

  byId("vaultRouteNewSession")?.addEventListener("click", () => {
    sessionCounter += 1;
    const input = byId<HTMLInputElement>("vaultRouteSession");
    if (input) input.value = `operator-session-${sessionCounter}`;
    lastRouteResult = null;
    renderVaultRouteResult();
  });

  byId<HTMLFormElement>("vaultRegisterForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement | null;
    const id = byId<HTMLInputElement>("vaultSkillId")?.value.trim() ?? "";
    const title = byId<HTMLInputElement>("vaultSkillTitle")?.value.trim() ?? "";
    const group = byId<HTMLSelectElement>("vaultSkillGroup")?.value ?? "general";
    const trigger = byId<HTMLInputElement>("vaultSkillTrigger")?.value.trim() ?? "";
    const tagsRaw = byId<HTMLInputElement>("vaultSkillTags")?.value ?? "";
    const risk = byId<HTMLSelectElement>("vaultSkillRisk")?.value ?? "read";
    const tokenCost = Number(byId<HTMLInputElement>("vaultSkillTokens")?.value ?? 200);
    const body = byId<HTMLTextAreaElement>("vaultSkillBody")?.value.trim() ?? "";
    const tags = tagsRaw.split(",").map((s) => s.trim()).filter(Boolean);

    const res = await reqJson<{ ok?: boolean; error?: string; detail?: string }>("/api/harness/vault/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, title, group, trigger, tags, risk, tokenCost, body }),
    });
    if (res.ok) {
      setText("vaultStatus", t("vaultRegistered"));
      form?.reset();
      await loadVault();
    } else {
      setText("vaultStatus", `${t("requestFailed")}: ${res.data.detail ?? res.data.error ?? res.status}`);
    }
  });

  byId<HTMLFormElement>("jobCreateForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement | null;
    const name = byId<HTMLInputElement>("jobName")?.value.trim() ?? "";
    const schedule = byId<HTMLInputElement>("jobSchedule")?.value.trim() ?? "";
    const intervalMs = Number(byId<HTMLInputElement>("jobIntervalMs")?.value ?? 86400000);
    const connectorRaw = byId<HTMLInputElement>("jobConnectorId")?.value.trim() ?? "";
    const prompt = byId<HTMLTextAreaElement>("jobPrompt")?.value.trim() ?? "";
    const res = await reqJson<{ ok?: boolean; error?: string; detail?: string }>("/api/harness/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        schedule,
        intervalMs,
        prompt,
        connectorId: connectorRaw ? connectorRaw : null,
      }),
    });
    if (res.ok) {
      setText("jobsStatus", t("jobsCreated"));
      form?.reset();
      const iv = byId<HTMLInputElement>("jobIntervalMs");
      if (iv) iv.value = "86400000";
      await loadJobs();
    } else {
      setText("jobsStatus", `${t("requestFailed")}: ${res.data.detail ?? res.data.error ?? res.status}`);
    }
  });

  byId<HTMLSelectElement>("mcpTransport")?.addEventListener("change", syncMcpTransportFields);

  byId<HTMLFormElement>("mcpAddForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement | null;
    const id = byId<HTMLInputElement>("mcpId")?.value.trim() ?? "";
    const name = byId<HTMLInputElement>("mcpName")?.value.trim() ?? "";
    const transport = (byId<HTMLSelectElement>("mcpTransport")?.value ?? "http") as "stdio" | "http";
    const command = byId<HTMLInputElement>("mcpCommand")?.value.trim() ?? "";
    const url = byId<HTMLInputElement>("mcpUrl")?.value.trim() ?? "";
    const envRaw = byId<HTMLInputElement>("mcpEnvKeys")?.value ?? "";
    const envKeys = envRaw.split(",").map((s) => s.trim()).filter(Boolean);

    const payload: Record<string, unknown> = {
      id,
      name,
      transport,
      ...(transport === "stdio" ? { command } : { url }),
      ...(envKeys.length ? { envKeys } : {}),
    };

    const res = await reqJson<{ ok?: boolean; error?: string; detail?: string }>("/api/mcp/servers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setText("mcpStatus", t("mcpAdded"));
      form?.reset();
      syncMcpTransportFields();
      await loadMcpServers();
    } else {
      setText("mcpStatus", `${t("requestFailed")}: ${res.data.detail ?? res.data.error ?? res.status}`);
    }
  });

  byId("diffRefreshBtn")?.addEventListener("click", () => {
    setText("diffStatus", "");
    void loadDiffChanges();
  });

  byId("diffAcceptBtn")?.addEventListener("click", async () => {
    if (!selectedDiffPath) return;
    const res = await reqJson<{ ok?: boolean; error?: string }>("/api/diff/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: selectedDiffPath }),
    });
    setText("diffStatus", res.ok ? t("diffAccepted") : `${t("requestFailed")}: ${res.data.error ?? res.status}`);
    await loadDiffChanges();
  });

  byId("diffRevertBtn")?.addEventListener("click", async () => {
    if (!selectedDiffPath) return;
    const res = await reqJson<{ ok?: boolean; error?: string }>("/api/diff/revert", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: selectedDiffPath }),
    });
    if (res.ok) {
      selectedDiffPath = null;
      selectedDiffPatch = "";
      setText("diffStatus", t("diffReverted"));
    } else {
      setText("diffStatus", `${t("requestFailed")}: ${res.data.error ?? res.status}`);
    }
    await loadDiffChanges();
  });

  byId("language")?.addEventListener("click", () => {
    setTimeout(() => {
      updateStaticLabels();
      if (activeTab) {
        showOperatorTab(activeTab);
        renderActive();
      }
    }, 10);
  });

  updateStaticLabels();
  syncMcpTransportFields();
}

wireOperatorUi();
