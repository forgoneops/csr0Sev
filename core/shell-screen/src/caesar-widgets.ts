// Real CAESAR workspace widgets: compact read-only summaries of APIs the shell already serves.
// Pure render and load functions are exported for tests; hydrateCaesarWidgets wires them into the dashboard.
type Lang = "en" | "pl";
type Row = { label: string; meta?: string };
/** `n`/`of` are the headline, `rows` the top items, `facts` extra counts. `empty` means the API returned nothing. */
export type WidgetView = { n: number | string; of?: number; rows: Row[]; facts: Array<{ k: string; v: string | number }>; empty: boolean };
export type WidgetState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; view: WidgetView };
type Fetch = (url: string) => Promise<Response>;
type Def = { nav: string; tab?: string; load: (get: <T>(url: string) => Promise<T>) => Promise<WidgetView> };

const LIST = 5;
const words: Record<Lang, Record<string, string>> = {
  en: {
    loading: "Loading…", error: "Could not load this widget.", retry: "Retry", open: "Open", untitled: "Untitled",
    "caesar-engines": "engines ready", "caesar-notes": "notes", "caesar-knowledge": "notes in the brain", "caesar-approvals": "waiting for approval",
    "caesar-running": "running now", "caesar-conversations": "conversations", "caesar-crew": "crew working", "caesar-machine": "self-test",
    "empty-caesar-engines": "No engines are configured yet.", "empty-caesar-notes": "No notes yet.", "empty-caesar-knowledge": "The brain has no notes yet.",
    "empty-caesar-approvals": "Nothing is waiting for approval.", "empty-caesar-running": "Nothing is running and nothing is waiting.",
    "empty-caesar-conversations": "No conversations yet.", "empty-caesar-crew": "No crew members yet.", "empty-caesar-machine": "No self-test results yet.",
    "fact-proposals": "Pending proposals", "fact-grants": "Active grants", "fact-egress": "Egress hosts allowed", "fact-waiting": "Waiting for you",
    s_ready: "ready", s_installed_only: "installed", s_signed_out: "signed out", s_not_installed: "not installed", s_version_unsupported: "unsupported version",
    s_connected_useless: "no models", s_error: "error", s_off: "off", s_ok: "ok", s_degraded: "degraded", s_failed: "failed",
    s_working: "working", s_idle: "idle", s_waiting: "waiting", s_disabled: "disabled",
  },
  pl: {
    loading: "Wczytywanie…", error: "Nie udało się wczytać widżetu.", retry: "Ponów", open: "Otwórz", untitled: "Bez tytułu",
    "caesar-engines": "silników gotowych", "caesar-notes": "notatek", "caesar-knowledge": "notatek w mózgu", "caesar-approvals": "czeka na zatwierdzenie",
    "caesar-running": "w toku", "caesar-conversations": "rozmów", "caesar-crew": "załogi pracuje", "caesar-machine": "autotest",
    "empty-caesar-engines": "Nie skonfigurowano jeszcze żadnych silników.", "empty-caesar-notes": "Brak notatek.", "empty-caesar-knowledge": "Mózg nie ma jeszcze notatek.",
    "empty-caesar-approvals": "Nic nie czeka na zatwierdzenie.", "empty-caesar-running": "Nic nie działa i nic nie czeka.",
    "empty-caesar-conversations": "Brak rozmów.", "empty-caesar-crew": "Brak członków załogi.", "empty-caesar-machine": "Brak wyników autotestu.",
    "fact-proposals": "Oczekujące propozycje", "fact-grants": "Aktywne zgody", "fact-egress": "Dozwolone hosty wyjścia", "fact-waiting": "Czeka na Ciebie",
    s_ready: "gotowy", s_installed_only: "zainstalowany", s_signed_out: "wylogowany", s_not_installed: "niezainstalowany", s_version_unsupported: "nieobsługiwana wersja",
    s_connected_useless: "brak modeli", s_error: "błąd", s_off: "wyłączony", s_ok: "ok", s_degraded: "częściowo", s_failed: "błąd",
    s_working: "pracuje", s_idle: "bezczynny", s_waiting: "czeka", s_disabled: "wyłączony",
  },
};
const tr = (lang: Lang, key: string): string => words[lang][key] ?? key;
const safe = (value: unknown): string => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const byNewest = <T>(items: T[], at: (item: T) => string): T[] => [...items].sort((a, b) => Date.parse(at(b)) - Date.parse(at(a)));
const day = (iso: string, lang: Lang): string => Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toLocaleDateString(lang);

type Summary = {
  waitingCount: number;
  work: { running: Array<{ title: string; owner: string }> };
  crew: Array<{ name: string; status: string }>;
};
const summary = (get: <T>(url: string) => Promise<T>) => get<{ summary: Summary }>("/api/operations/summary").then(r => r.summary);

const DEFS: Record<string, Def> = {
  "caesar-engines": { nav: "navDesk", tab: "deskTabEngines", async load(get) {
    const all = (await get<{ connectors?: Array<{ label: string; enabled: boolean; health: { transportState: string } }> }>("/api/connectors")).connectors ?? [];
    const state = (c: typeof all[number]) => c.enabled ? c.health.transportState : "off";
    return { n: all.filter(c => state(c) === "ready").length, of: all.length, rows: all.slice(0, LIST).map(c => ({ label: c.label, meta: state(c) })), facts: [], empty: all.length === 0 };
  } },
  "caesar-notes": { nav: "navBrain", async load(get) {
    const all = (await get<{ notes?: Array<{ title: string; mtime: string }> }>("/api/brain/notes")).notes ?? [];
    return { n: all.length, rows: byNewest(all, x => x.mtime).slice(0, LIST).map(x => ({ label: x.title, meta: x.mtime })), facts: [], empty: all.length === 0 };
  } },
  "caesar-knowledge": { nav: "navBrain", async load(get) {
    const s = (await get<{ status: { notes: number; proposals: number; activeGrants: number } }>("/api/brain/status")).status;
    return { n: s.notes, rows: [], facts: [{ k: "fact-proposals", v: s.proposals }, { k: "fact-grants", v: s.activeGrants }], empty: s.notes === 0 };
  } },
  "caesar-approvals": { nav: "navApprovals", async load(get) {
    const pending = (await get<{ approvals?: Array<{ actionSummary: string; toolName: string }> }>("/api/approvals?status=pending")).approvals ?? [];
    // Egress is a bonus line: a refused or failed policy read must not hide the approvals.
    const hosts = await get<{ hosts?: Array<{ enabled: boolean }> }>("/api/egress/policy").then(r => r.hosts, () => undefined);
    return {
      n: pending.length, rows: pending.slice(0, LIST).map(a => ({ label: a.actionSummary, meta: a.toolName })),
      facts: hosts ? [{ k: "fact-egress", v: `${hosts.filter(h => h.enabled).length} / ${hosts.length}` }] : [], empty: pending.length === 0,
    };
  } },
  "caesar-running": { nav: "navOperations", async load(get) {
    const s = await summary(get);
    return { n: s.work.running.length, rows: s.work.running.slice(0, LIST).map(w => ({ label: w.title, meta: w.owner })), facts: [{ k: "fact-waiting", v: s.waitingCount }], empty: s.work.running.length === 0 && s.waitingCount === 0 };
  } },
  "caesar-conversations": { nav: "navChat", async load(get) {
    const all = (await get<{ sessions?: Array<{ title: string; updatedAt: string }> }>("/api/chat/sessions")).sessions ?? [];
    return { n: all.length, rows: byNewest(all, x => x.updatedAt).slice(0, LIST).map(x => ({ label: x.title, meta: x.updatedAt })), facts: [], empty: all.length === 0 };
  } },
  "caesar-crew": { nav: "navOperations", async load(get) {
    const crew = (await summary(get)).crew ?? [];
    return { n: crew.filter(m => m.status === "working").length, of: crew.length, rows: crew.slice(0, LIST).map(m => ({ label: m.name, meta: m.status })), facts: [], empty: crew.length === 0 };
  } },
  "caesar-machine": { nav: "openSetup", async load(get) {
    const r = (await get<{ report: { status: string; checks: Array<{ label: string; status: string }> } }>("/api/setup/doctor")).report;
    const checks = [...r.checks].sort((a, b) => Number(a.status === "ok") - Number(b.status === "ok"));
    return { n: r.status, rows: checks.slice(0, LIST).map(c => ({ label: c.label, meta: c.status })), facts: [], empty: checks.length === 0 };
  } },
};

export const CAESAR_WIDGET_IDS: readonly string[] = Object.keys(DEFS);
export const isCaesarWidget = (id: string): boolean => Object.hasOwn(DEFS, id);

/** Fetches and normalises one widget's data. Rejects on any non-2xx answer or bad JSON. */
export async function loadCaesarWidget(id: string, fetchImpl: Fetch = fetch): Promise<WidgetView> {
  const def = DEFS[id];
  if (!def) throw new Error("unknown_widget");
  return def.load(async <T>(url: string) => {
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(String(res.status));
    return await res.json() as T;
  });
}

const open = (lang: Lang) => `<button type="button" class="cw-open" data-cw-open>${safe(tr(lang, "open"))}</button>`;
const meta = (m: string | undefined, lang: Lang) => m === undefined ? "" : safe(words[lang]["s_" + m] ?? (Number.isNaN(Date.parse(m)) ? m : day(m, lang)));

/** The tile body for one widget in one state. */
export function renderCaesarWidget(id: string, state: WidgetState, lang: Lang): string {
  if (state.kind === "loading") return `<p class="cw-note cw-loading" role="status">${safe(tr(lang, "loading"))}</p>`;
  if (state.kind === "error") return `<p class="cw-note cw-error" role="alert">${safe(tr(lang, "error"))}</p><button type="button" class="cw-open" data-cw-retry>${safe(tr(lang, "retry"))}</button>`;
  const v = state.view;
  const facts = v.facts.map(f => `<li class="cw-fact"><span>${safe(tr(lang, f.k))}</span><b>${safe(f.v)}</b></li>`).join("");
  const head = v.empty ? `<p class="cw-note cw-empty">${safe(tr(lang, "empty-" + id))}</p>`
    : `<p class="cw-head"><strong>${safe(words[lang]["s_" + v.n] ?? v.n)}</strong>${v.of === undefined ? "" : `<span> / ${safe(v.of)}</span>`} <span>${safe(tr(lang, id))}</span></p>`
      + `<ul class="cw-list">${v.rows.map(r => `<li><span>${safe(r.label || tr(lang, "untitled"))}</span><small>${meta(r.meta, lang)}</small></li>`).join("")}</ul>`;
  return head + (facts ? `<ul class="cw-list cw-facts">${facts}</ul>` : "") + open(lang);
}

const TTL_MS = 15_000;
const cache = new Map<string, { state: WidgetState; at: number }>();
const inflight = new Set<string>();
const epochs = new Map<string, number>();
let lastLang: Lang = "en";

function go(id: string): void {
  const def = DEFS[id];
  document.getElementById(def!.nav)?.click();
  if (def!.tab) document.getElementById(def!.tab)?.click();
}

function paintWidget(el: HTMLElement, root: ParentNode, lang: Lang, fetchImpl: Fetch): void {
  const id = el.dataset.cw!;
  el.innerHTML = renderCaesarWidget(id, cache.get(id)?.state ?? { kind: "loading" }, lang);
  el.querySelector<HTMLButtonElement>("[data-cw-open]")?.addEventListener("click", () => go(id));
  el.querySelector<HTMLButtonElement>("[data-cw-retry]")?.addEventListener("click", () => {
    refreshCaesarWidget(id, root, lastLang, fetchImpl);
  });
}

function startWidgetLoad(id: string, root: ParentNode, lang: Lang, fetchImpl: Fetch, force: boolean): void {
  const hit = cache.get(id);
  if (!force && (inflight.has(id) || (hit && hit.state.kind === "ready" && Date.now() - hit.at < TTL_MS))) return;
  const epoch = (epochs.get(id) ?? 0) + 1;
  epochs.set(id, epoch);
  inflight.add(id);
  loadCaesarWidget(id, fetchImpl).then<WidgetState, WidgetState>(view => ({ kind: "ready", view }), () => ({ kind: "error" })).then(state => {
    if (epochs.get(id) !== epoch) return;
    inflight.delete(id);
    cache.set(id, { state, at: Date.now() });
    const activeLang = lastLang || lang;
    root.querySelectorAll<HTMLElement>(`[data-cw="${id}"]`).forEach(el => paintWidget(el, root, activeLang, fetchImpl));
  });
}

/** Forces one widget to bypass TTL and supersede any stale in-flight load without clearing other widget caches. */
export function refreshCaesarWidget(id: string, root: ParentNode = document, lang: Lang = lastLang, fetchImpl: Fetch = fetch): void {
  if (!isCaesarWidget(id)) return;
  lastLang = lang;
  cache.delete(id);
  epochs.set(id, (epochs.get(id) ?? 0) + 1);
  inflight.delete(id);
  if (root.querySelectorAll<HTMLElement>(`[data-cw="${id}"]`).length === 0) return;
  startWidgetLoad(id, root, lang, fetchImpl, true);
}

/** Paints every `[data-cw]` tile body under `root`; shows cached data at once and refetches stale or failed ones. */
export function hydrateCaesarWidgets(root: ParentNode, lang: Lang, fetchImpl: Fetch = fetch): void {
  lastLang = lang;
  const ids = new Set<string>();
  root.querySelectorAll<HTMLElement>("[data-cw]").forEach(el => { paintWidget(el, root, lang, fetchImpl); ids.add(el.dataset.cw!); });
  for (const id of ids) startWidgetLoad(id, root, lang, fetchImpl, false);
}
