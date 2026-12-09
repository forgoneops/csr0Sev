import type { BackupPreview, UpdateReceipt } from "../../updater/src/types.ts";
import type { UpdaterStatus } from "./updater-api.ts";

type Lang = "en" | "pl";
const words: Record<Lang, Record<string, string>> = {
  en: {
    eyebrow: "SYSTEM CARE", title: "Updates", lede: "Build status, backup preview and recovery history.", refresh: "Refresh",
    buildLabel: "CURRENT BUILD", buildId: "Build", channel: "Channel", status: "Status", updatedAt: "Updated",
    latestReceipt: "LATEST RECEIPT", backupPreview: "Preview backup", recoveryLabel: "RECOVERY", recoveryTitle: "Interrupted update",
    recoveryEmpty: "No recovery action has been reported.", recover: "Recover interrupted update", unavailable: "Updater is not configured for this installation.",
    loadFailed: "Could not load updater status.", noReceipt: "No update receipt yet.", previewFailed: "Could not preview this backup.",
    previewHeading: "Backup contents", total: "files", bytes: "bytes", applied: "Update applied", rolled_back: "Update rolled back",
    refused: "Update refused", recovered: "Interrupted update rolled back from its backup.", notRecovered: "No interrupted update was eligible for recovery.",
    recovering: "Recovering…", state_ready: "Ready", state_updating: "Update in progress", empty: "—",
  },
  pl: {
    eyebrow: "KONSERWACJA SYSTEMU", title: "Aktualizacje", lede: "Stan kompilacji, podgląd kopii i historia odzyskiwania.", refresh: "Odśwież",
    buildLabel: "BIEŻĄCA KOMPILACJA", buildId: "Kompilacja", channel: "Kanał", status: "Stan", updatedAt: "Aktualizacja",
    latestReceipt: "OSTATNIE POTWIERDZENIE", backupPreview: "Podgląd kopii", recoveryLabel: "ODZYSKIWANIE", recoveryTitle: "Przerwana aktualizacja",
    recoveryEmpty: "Brak raportu odzyskiwania.", recover: "Odzyskaj po przerwanej aktualizacji", unavailable: "Aktualizator nie jest skonfigurowany dla tej instalacji.",
    loadFailed: "Nie udało się wczytać stanu aktualizatora.", noReceipt: "Brak potwierdzenia aktualizacji.", previewFailed: "Nie udało się wyświetlić kopii.",
    previewHeading: "Zawartość kopii", total: "plików", bytes: "bajtów", applied: "Aktualizacja zastosowana", rolled_back: "Aktualizacja cofnięta",
    refused: "Aktualizacja odrzucona", recovered: "Przerwaną aktualizację cofnięto z kopii.", notRecovered: "Brak przerwanej aktualizacji do odzyskania.",
    recovering: "Odzyskiwanie…", state_ready: "Gotowy", state_updating: "Aktualizacja w toku", empty: "—",
  },
};

export function updaterUiText(lang: Lang, key: string): string { return words[lang][key] ?? key; }
export function updaterReceiptText(receipt: UpdateReceipt | null, lang: Lang): string {
  return receipt ? updaterUiText(lang, receipt.outcome) : updaterUiText(lang, "noReceipt");
}
const safe = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!));
export function renderBackupPreview(preview: BackupPreview, lang: Lang): string {
  const heading = updaterUiText(lang, "previewHeading");
  const rows = preview.entries.map(entry => "<li>" + safe(entry.path) + " · " + safe(entry.category) + " · " + entry.sizeBytes + " " + updaterUiText(lang, "bytes") + "</li>").join("");
  return "<strong>" + heading + "</strong><p>" + preview.totalFiles + " " + updaterUiText(lang, "total") + " · " + preview.totalBytes + " " + updaterUiText(lang, "bytes") + "</p><ul>" + rows + "</ul>";
}

function byId<T extends HTMLElement>(id: string): T | null { return document.getElementById(id) as T | null; }
function lang(): Lang { return document.documentElement.lang === "pl" ? "pl" : "en"; }
function setText(id: string, value: string): void { const el = byId(id); if (el) el.textContent = value; }
function showError(message: string): void { const el = byId("updaterError"); if (!el) return; el.textContent = message; el.classList.remove("hidden"); }

export function wireUpdaterUi(fetchImpl: typeof fetch = fetch): void {
  const view = byId("updaterView");
  const nav = byId<HTMLButtonElement>("navUpdater");
  if (!view || !nav) return;
  let current: UpdaterStatus | null = null;
  let recoveryMessage = "";
  const label = (key: string) => updaterUiText(lang(), key);
  const labels = () => {
    document.querySelectorAll<HTMLElement>("[data-updater]").forEach(el => {
      const key = el.dataset.updater;
      if (key) el.textContent = label(key);
    });
  };
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetchImpl(path, init);
    const data = await response.json() as { ok?: boolean; error?: string } & Record<string, unknown>;
    if (!response.ok || data.ok === false) throw new Error(data.error ?? "request_failed");
    return data as T;
  };
  const render = () => {
    labels();
    byId("updaterError")?.classList.add("hidden");
    if (!current) return;
    const stamp = current.stamp;
    const latestReceipt = current.latestReceipt;
    setText("updaterBuildTitle", stamp.version);
    setText("updaterBuildId", stamp.buildId);
    setText("updaterChannel", stamp.channel);
    setText("updaterStatus", label(stamp.state === "ready" ? "state_ready" : "state_updating"));
    setText("updaterUpdatedAt", new Date(stamp.updatedAt).toLocaleString(lang()));
    setText("updaterReceiptTitle", latestReceipt ? latestReceipt.fromVersion + " → " + latestReceipt.toVersion : label("noReceipt"));
    setText("updaterReceiptOutcome", updaterReceiptText(latestReceipt, lang()));
    setText("updaterReceiptReason", latestReceipt?.reason ?? "");
    const preview = byId<HTMLButtonElement>("updaterBackupPreview");
    const backupId = latestReceipt?.backupId;
    if (preview) { preview.dataset.backupId = backupId ?? ""; preview.classList.toggle("hidden", !backupId); }
    const details = byId("updaterBackupDetails");
    details?.classList.add("hidden");
    if (details) details.innerHTML = "";
    setText("updaterRecoveryOutcome", recoveryMessage || label("recoveryEmpty"));
    byId("updaterRecover")?.classList.toggle("hidden", stamp.state !== "updating");
  };
  const refresh = async () => {
    try { current = await call<UpdaterStatus>("/api/updater/status"); render(); }
    catch (error) {
      current = null; labels();
      showError((error as Error).message === "updater_unavailable" ? label("unavailable") : label("loadFailed"));
    }
  };
  const show = () => {
    ["main.shell", "#chatView", "#approvalsView", "#brainView"].forEach(selector => document.querySelector(selector)?.classList.add("hidden"));
    view.classList.remove("hidden");
    document.querySelectorAll(".shell-nav .nav-tab").forEach(el => el.classList.remove("active"));
    nav.classList.add("active");
    void refresh();
  };

  nav.addEventListener("click", show);
  ["navWorkspaces", "navChat", "navApprovals", "navBrain"].forEach(id => byId(id)?.addEventListener("click", () => {
    view.classList.add("hidden"); nav.classList.remove("active");
  }));
  byId("updaterRefresh")?.addEventListener("click", () => void refresh());
  byId<HTMLButtonElement>("updaterBackupPreview")?.addEventListener("click", async event => {
    const id = (event.currentTarget as HTMLButtonElement).dataset.backupId;
    if (!id) return;
    try {
      const result = await call<{ preview: BackupPreview }>("/api/updater/backups/" + encodeURIComponent(id) + "/preview");
      const details = byId("updaterBackupDetails");
      if (details) { details.innerHTML = renderBackupPreview(result.preview, lang()); details.classList.remove("hidden"); }
    } catch { showError(label("previewFailed")); }
  });
  byId("updaterRecover")?.addEventListener("click", async () => {
    const button = byId<HTMLButtonElement>("updaterRecover");
    if (!button) return;
    button.disabled = true; button.textContent = label("recovering");
    try {
      const result = await call<{ recovered: boolean }>("/api/updater/recover", { method: "POST" });
      recoveryMessage = label(result.recovered ? "recovered" : "notRecovered");
      await refresh();
    } catch { showError(label("loadFailed")); }
    finally { button.disabled = false; labels(); }
  });
  byId("language")?.addEventListener("click", () => setTimeout(render, 0));
}

if (typeof document !== "undefined") wireUpdaterUi();
