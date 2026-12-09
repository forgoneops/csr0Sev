// caesar-widgets (A-202): live widgets with a focus view and per-widget settings.
// Runs in the module sandbox: no network, read-only folder, no state. The host passes data sources and
// settings in the payload, stores what configure() returns, and renders the view model below.
// Self-contained on purpose: only this file is checksummed, so it imports nothing.

type Lang = "en" | "pl";
type T = { en: string; pl: string };
export type ViewState = "ok" | "unknown" | "error";
export interface ViewLine { label: string; value: string; tone?: "ok" | "warn" | "bad" }
/** UI contract: everything the host may draw for a widget. Plain data, no HTML. */
export interface WidgetView { kind: string; id: string; title: string; state: ViewState; focus: boolean; lines: ViewLine[]; note?: string }
export interface WidgetInstance { kind: string; id: string; settings?: Record<string, unknown> }
export interface Sources {
  now?: string;
  doctor?: { status: "ok" | "degraded" | "failed"; checks: { label: string; status: "ok" | "degraded" | "failed" }[] };
  agents?: { label: string; state: string }[];
}
type FieldSpec = { type: "string"; max: number; default: string; label: T } | { type: "boolean"; default: boolean; label: T };

const t = (lang: Lang, x: T) => x[lang];
const UNKNOWN: T = { en: "unknown", pl: "nieznane" };
const NO_DATA: T = { en: "No data from the app yet. Shown as unknown, not guessed.", pl: "Brak danych z aplikacji. Pokazane jako nieznane, nie zgadywane." };
const TONE = { ok: "ok", degraded: "warn", failed: "bad" } as const;
const STATUS: Record<"ok" | "degraded" | "failed", T> = { ok: { en: "ok", pl: "ok" }, degraded: { en: "warning", pl: "ostrzeżenie" }, failed: { en: "failed", pl: "błąd" } };

function validZone(z: string): boolean {
  try { new Intl.DateTimeFormat("en", { timeZone: z }); return true; } catch { return false; }
}

interface Kind {
  title: T;
  settings: Record<string, FieldSpec>;
  check?: (s: Record<string, unknown>) => { field: string; message: T } | null;
  render(s: Record<string, unknown>, src: Sources, lang: Lang, focus: boolean): Omit<WidgetView, "kind" | "id" | "focus">;
}

const KINDS: Record<string, Kind> = {
  clock: {
    title: { en: "Clock", pl: "Zegar" },
    settings: {
      timeZone: { type: "string", max: 64, default: "UTC", label: { en: "Time zone", pl: "Strefa czasowa" } },
      seconds: { type: "boolean", default: false, label: { en: "Show seconds", pl: "Pokaż sekundy" } },
    },
    check: s => validZone(String(s.timeZone)) ? null : { field: "timeZone", message: { en: "Unknown time zone.", pl: "Nieznana strefa czasowa." } },
    render(s, src, lang, focus) {
      const title = t(lang, this.title);
      const when = src.now ? new Date(src.now) : null;
      if (!when || Number.isNaN(when.getTime())) return { title, state: "unknown", lines: [{ label: t(lang, this.title), value: t(lang, UNKNOWN) }], note: t(lang, NO_DATA) };
      const zone = String(s.timeZone);
      const locale = lang === "pl" ? "pl-PL" : "en-GB";
      const lines: ViewLine[] = [{ label: zone, value: when.toLocaleTimeString(locale, { timeZone: zone, hour: "2-digit", minute: "2-digit", ...(s.seconds ? { second: "2-digit" } : {}) }) }];
      if (focus) lines.push({ label: lang === "pl" ? "Data" : "Date", value: when.toLocaleDateString(locale, { timeZone: zone, weekday: "long", year: "numeric", month: "long", day: "numeric" }) });
      return { title, state: "ok", lines };
    },
  },
  note: {
    title: { en: "Note", pl: "Notatka" },
    settings: { text: { type: "string", max: 2000, default: "", label: { en: "Text", pl: "Tekst" } } },
    render(s, _src, lang, focus) {
      const text = String(s.text);
      const title = t(lang, this.title);
      if (!text.trim()) return { title, state: "ok", lines: [], note: lang === "pl" ? "Pusta notatka. Otwórz ustawienia, aby coś zapisać." : "Empty note. Open settings to write something." };
      const shown = focus ? text : text.split("\n").slice(0, 3).join("\n").slice(0, 160);
      return { title, state: "ok", lines: [{ label: "", value: shown }], ...(shown.length < text.length ? { note: lang === "pl" ? "Otwórz, aby zobaczyć całość." : "Open to see all of it." } : {}) };
    },
  },
  system: {
    title: { en: "System health", pl: "Stan systemu" },
    settings: {},
    render(_s, src, lang, focus) {
      const title = t(lang, this.title);
      const d = src.doctor;
      if (!d) return { title, state: "unknown", lines: [{ label: title, value: t(lang, UNKNOWN) }], note: t(lang, NO_DATA) };
      const bad = d.checks.filter(c => c.status !== "ok");
      const lines: ViewLine[] = [{ label: lang === "pl" ? "Ogólnie" : "Overall", value: t(lang, STATUS[d.status]), tone: TONE[d.status] }];
      for (const c of focus ? d.checks : bad) lines.push({ label: c.label, value: t(lang, STATUS[c.status]), tone: TONE[c.status] });
      return { title, state: "ok", lines };
    },
  },
  agents: {
    title: { en: "Agents", pl: "Agenci" },
    settings: { provenOnly: { type: "boolean", default: false, label: { en: "Only tested agents", pl: "Tylko przetestowani agenci" } } },
    render(s, src, lang, focus) {
      const title = t(lang, this.title);
      if (!src.agents) return { title, state: "unknown", lines: [{ label: title, value: t(lang, UNKNOWN) }], note: t(lang, NO_DATA) };
      const list = s.provenOnly ? src.agents.filter(a => a.state === "proven") : src.agents;
      const shown = focus ? list : list.slice(0, 4);
      const lines = shown.map(a => ({ label: a.label, value: a.state.replace(/_/g, " "), tone: (a.state === "proven" ? "ok" : a.state === "ready" ? "warn" : "bad") as ViewLine["tone"] }));
      return { title, state: "ok", lines, ...(list.length === 0 ? { note: lang === "pl" ? "Brak agentów." : "No agents." } : shown.length < list.length ? { note: lang === "pl" ? `I ${list.length - shown.length} więcej.` : `And ${list.length - shown.length} more.` } : {}) };
    },
  },
};

const lang = (p: Record<string, unknown>): Lang => (p.lang === "pl" ? "pl" : "en");
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
// Own keys only, so "__proto__" or "toString" from a saved blob is not a widget.
const kindOf = (kind: string): Kind | undefined => (Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined);

/** Settings with defaults filled in. Unknown fields are dropped; wrong types and too-long text are errors. */
export function configure(kind: string, raw: unknown, l: Lang = "en"): { ok: true; settings: Record<string, unknown> } | { ok: false; errors: { field: string; message: string }[] } {
  const k = kindOf(kind);
  if (!k) return { ok: false, errors: [{ field: "kind", message: l === "pl" ? "Nieznany widżet." : "Unknown widget." }] };
  const input = raw === undefined ? {} : obj(raw);
  if (!input) return { ok: false, errors: [{ field: "settings", message: l === "pl" ? "Ustawienia muszą być obiektem." : "Settings must be an object." }] };
  const out: Record<string, unknown> = {}, errors: { field: string; message: string }[] = [];
  for (const [field, spec] of Object.entries(k.settings)) {
    const v = input[field] ?? spec.default;
    if (spec.type === "boolean" && typeof v !== "boolean") errors.push({ field, message: l === "pl" ? "Musi być tak albo nie." : "Must be yes or no." });
    else if (spec.type === "string" && (typeof v !== "string" || v.length > spec.max)) errors.push({ field, message: l === "pl" ? `Tekst do ${spec.max} znaków.` : `Text up to ${spec.max} characters.` });
    else out[field] = v;
  }
  if (!errors.length && k.check) { const e = k.check(out); if (e) errors.push({ field: e.field, message: t(l, e.message) }); }
  return errors.length ? { ok: false, errors } : { ok: true, settings: out };
}

export function render(w: unknown, sources: unknown = {}, l: Lang = "en", focus = false): WidgetView {
  const inst = obj(w);
  const kind = typeof inst?.kind === "string" ? inst.kind : "";
  const id = typeof inst?.id === "string" && ID.test(inst.id) ? inst.id : "invalid";
  const k = kindOf(kind);
  const err = (msg: string): WidgetView => ({ kind, id, title: kind || "?", state: "error", focus, lines: [], note: msg });
  if (!k) return err(l === "pl" ? "Nieznany widżet." : "Unknown widget.");
  if (id === "invalid") return err(l === "pl" ? "Nieprawidłowy identyfikator widżetu." : "Invalid widget id.");
  const s = configure(kind, inst?.settings, l);
  if (!s.ok) return err(s.errors.map(e => `${e.field}: ${e.message}`).join(" "));
  return { kind, id, focus, ...k.render(s.settings, (obj(sources) ?? {}) as Sources, l, focus) };
}

export function catalog(l: Lang = "en") {
  return Object.entries(KINDS).map(([kind, k]) => ({
    kind, title: t(l, k.title),
    settings: Object.entries(k.settings).map(([field, s]) => ({ field, type: s.type, label: t(l, s.label), default: s.default, ...(s.type === "string" ? { max: s.max } : {}) })),
  }));
}

export const CONTRACT = {
  module: "caesar-widgets",
  actions: {
    contract: { payload: "{}", returns: "this object" },
    catalog: { payload: "{ lang? }", returns: "{ kind, title, settings: { field, type, label, default, max? }[] }[]" },
    configure: { payload: "{ kind, settings, lang? }", returns: "{ ok: true, settings } | { ok: false, errors: { field, message }[] }" },
    render: { payload: "{ widget: { kind, id, settings }, sources: { now?, doctor?, agents? }, focus?, lang? }", returns: "WidgetView" },
  },
  view: "WidgetView { kind, id, title, state: ok|unknown|error, focus, lines: { label, value, tone?: ok|warn|bad }[], note? }",
  storage: "Stateless. The host stores the settings returned by configure and passes them back in render.",
} as const;

export function smoke(): boolean {
  const v = render({ kind: "clock", id: "c1", settings: { timeZone: "Europe/Warsaw" } }, { now: "2026-12-07T12:00:00Z" }, "en", true);
  return v.state === "ok" && v.lines[0]!.value === "13:00" && render({ kind: "system", id: "s1" }, {}).state === "unknown" && catalog().length === 4;
}

export function handle(action: string, payload: unknown): unknown {
  const p = obj(payload) ?? {};
  switch (action) {
    case "contract": return CONTRACT;
    case "catalog": return catalog(lang(p));
    case "configure": return configure(typeof p.kind === "string" ? p.kind : "", p.settings, lang(p));
    case "render": return render(p.widget, p.sources, lang(p), p.focus === true);
    // Never throw here: the sandbox treats a throw as a crash and the host disables the module.
    default: return { ok: false, error: "unknown_action", action };
  }
}
