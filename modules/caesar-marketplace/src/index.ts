// caesar-marketplace (A-110, A-253): search, inspect and install skills, plugins and modules, with one
// approval card. Runs in the module sandbox without network: the host fetches the catalog and the package,
// passes the catalog and the package's SHA-256 here, and only installs what install_plan approves.
// Self-contained on purpose: only this file is checksummed, so it imports nothing.
import { createHash } from "node:crypto";

type Lang = "en" | "pl";
type T = { en: string; pl: string };
export type PackageKind = "skill" | "plugin" | "module";
export interface Package { id: string; kind: PackageKind; name: string; version: string; summary: T; rights: string[]; sha256: string; tags?: string[] }
export interface Installed { id: string; version: string }

/** Rights a package may declare. Mirrors the module host's grants (a test guards against drift). */
export const RIGHTS: Record<string, { risk: "low" | "medium" | "high"; text: T }> = {
  "ui:panel": { risk: "low", text: { en: "Shows its own panel.", pl: "Pokazuje własny panel." } },
  "ui:livebar": { risk: "low", text: { en: "Shows status in the live bar.", pl: "Pokazuje stan na pasku na żywo." } },
  "storage:scoped": { risk: "low", text: { en: "Keeps its own data, separate from yours.", pl: "Przechowuje własne dane, oddzielnie od twoich." } },
  "chat:command": { risk: "medium", text: { en: "Adds commands you can use in chat.", pl: "Dodaje polecenia, których możesz użyć w czacie." } },
  "events:subscribe": { risk: "medium", text: { en: "Sees app events, such as a workspace opening.", pl: "Widzi zdarzenia aplikacji, na przykład otwarcie obszaru roboczego." } },
  "network:egress": { risk: "high", text: { en: "Can connect to the internet.", pl: "Może łączyć się z internetem." } },
};
const RANK = { low: 0, medium: 1, high: 2 } as const;
// Own keys only, so a declared right like "toString" is unknown, not allowed.
const rightOf = (r: string) => (Object.hasOwn(RIGHTS, r) ? RIGHTS[r] : undefined);
const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const HEX = /^[0-9a-f]{64}$/;
const KINDS: PackageKind[] = ["skill", "plugin", "module"];

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
const lang = (p: Record<string, unknown>): Lang => (p.lang === "pl" ? "pl" : "en");

export function compareVersions(a: string, b: string): number {
  const x = SEMVER.exec(a), y = SEMVER.exec(b);
  if (!x || !y) return 0;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) - Number(y[i]);
  if (x[4] === y[4]) return 0;
  return x[4] === undefined ? 1 : y[4] === undefined ? -1 : x[4]! < y[4]! ? -1 : 1;
}

/** Keeps only well-formed entries; the catalog comes from outside, so nothing in it is trusted. */
export function parseIndex(raw: unknown): { packages: Package[]; rejected: number } {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const packages: Package[] = [];
  for (const r of list) {
    const p = obj(r), s = obj(p?.summary);
    if (!p || typeof p.id !== "string" || !ID.test(p.id) || seen.has(p.id) || !KINDS.includes(p.kind as PackageKind) ||
        typeof p.name !== "string" || !p.name.trim() || p.name.length > 80 || typeof p.version !== "string" || !SEMVER.test(p.version) ||
        typeof p.sha256 !== "string" || !HEX.test(p.sha256) || !Array.isArray(p.rights) || !p.rights.every(x => typeof x === "string") ||
        !s || typeof s.en !== "string" || typeof s.pl !== "string" || (p.tags !== undefined && (!Array.isArray(p.tags) || !p.tags.every(x => typeof x === "string")))) continue;
    seen.add(p.id);
    packages.push({ id: p.id, kind: p.kind as PackageKind, name: p.name, version: p.version, summary: { en: s.en.slice(0, 300), pl: s.pl.slice(0, 300) }, rights: [...new Set(p.rights as string[])].sort(), sha256: p.sha256, ...(p.tags ? { tags: (p.tags as string[]).slice(0, 10) } : {}) });
  }
  return { packages, rejected: list.length - packages.length };
}

function parseInstalled(raw: unknown): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of Array.isArray(raw) ? raw : []) { const i = obj(r); if (i && typeof i.id === "string" && typeof i.version === "string") m.set(i.id, i.version); }
  return m;
}

function explainRights(rights: string[], l: Lang) {
  return rights.map(r => rightOf(r) ? { right: r, risk: rightOf(r)!.risk, text: rightOf(r)!.text[l] } : { right: r, risk: "high" as const, text: l === "pl" ? "Nieznane uprawnienie: instalacja zablokowana." : "Unknown right: install blocked." });
}
const riskOf = (rights: string[]) => rights.reduce<"low" | "medium" | "high">((w, r) => { const k = rightOf(r)?.risk ?? "high"; return RANK[k] > RANK[w] ? k : w; }, "low");

function row(p: Package, installed: Map<string, string>, l: Lang) {
  const have = installed.get(p.id) ?? null;
  return { id: p.id, kind: p.kind, name: p.name, version: p.version, summary: p.summary[l], installedVersion: have, updateWaiting: have !== null && compareVersions(p.version, have) > 0, risk: riskOf(p.rights) };
}

export function search(raw: Record<string, unknown>) {
  const l = lang(raw), { packages, rejected } = parseIndex(raw.index), installed = parseInstalled(raw.installed);
  const q = typeof raw.query === "string" ? raw.query.trim().toLowerCase().slice(0, 100) : "";
  const kind = KINDS.includes(raw.kind as PackageKind) ? raw.kind as PackageKind : null;
  const scored = packages.filter(p => !kind || p.kind === kind).map(p => {
    if (!q) return { p, score: 1 };
    const name = p.name.toLowerCase(), id = p.id.toLowerCase();
    const score = name === q || id === q ? 4 : name.startsWith(q) || id.startsWith(q) ? 3 : name.includes(q) || id.includes(q) ? 2
      : (p.tags ?? []).some(t => t.toLowerCase() === q) ? 1.5 : `${p.summary.en} ${p.summary.pl}`.toLowerCase().includes(q) ? 1 : 0;
    return { p, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name));
  return { results: scored.map(x => row(x.p, installed, l)), rejected };
}

export function inspect(raw: Record<string, unknown>) {
  const l = lang(raw), { packages } = parseIndex(raw.index), installed = parseInstalled(raw.installed);
  const p = packages.find(x => x.id === raw.id);
  if (!p) return { ok: false as const, error: "not_found" };
  return { ok: true as const, package: { ...row(p, installed, l), sha256: p.sha256, tags: p.tags ?? [], rights: explainRights(p.rights, l) } };
}

/** A-253: what is installed, what each declared, and which have updates waiting. */
export function installedList(raw: Record<string, unknown>) {
  const l = lang(raw), { packages } = parseIndex(raw.index), installed = parseInstalled(raw.installed);
  return [...installed].map(([id, version]) => {
    const p = packages.find(x => x.id === id);
    if (!p) return { id, installedVersion: version, inCatalog: false, updateWaiting: false, rights: [] as ReturnType<typeof explainRights> };
    return { ...row(p, installed, l), inCatalog: true, rights: explainRights(p.rights, l) };
  });
}

const cardIdOf = (p: Package) => createHash("sha256").update(JSON.stringify([p.id, p.version, p.sha256, p.rights])).digest("hex");

export type Plan =
  | { status: "refused"; reason: "not_found" | "tampered" | "unknown_right" | "approval_stale" | "invalid_request"; message: string }
  | { status: "needs_approval"; card: ReturnType<typeof card> }
  | { status: "denied"; cardId: string }
  | { status: "approved"; cardId: string; install: { id: string; kind: PackageKind; version: string; sha256: string; rights: string[] } };

function card(p: Package, installed: Map<string, string>, l: Lang) {
  const have = installed.get(p.id) ?? null;
  return {
    cardId: cardIdOf(p), id: p.id, kind: p.kind, name: p.name, version: p.version, sha256: p.sha256, installedVersion: have,
    action: have === null ? "install" : compareVersions(p.version, have) > 0 ? "update" : "reinstall",
    risk: riskOf(p.rights), rights: explainRights(p.rights, l),
    question: l === "pl" ? `Zainstalować ${p.name} ${p.version}?` : `Install ${p.name} ${p.version}?`,
  };
}

const MSG: Record<string, T> = {
  not_found: { en: "This package is not in the catalog.", pl: "Tego pakietu nie ma w katalogu." },
  tampered: { en: "The downloaded package does not match the catalog. It was not installed.", pl: "Pobrany pakiet nie zgadza się z katalogiem. Nie został zainstalowany." },
  unknown_right: { en: "The package asks for a right Caesar does not know. It was not installed.", pl: "Pakiet prosi o uprawnienie, którego Caesar nie zna. Nie został zainstalowany." },
  approval_stale: { en: "The package changed since you approved it. Review the new card.", pl: "Pakiet zmienił się od twojej zgody. Sprawdź nową kartę." },
  invalid_request: { en: "Missing package id or package hash.", pl: "Brak identyfikatora albo skrótu pakietu." },
};

/**
 * A-110: nothing installs without an approval, and a tampered package is refused. The approval is bound
 * to the exact card (id, version, hash, rights), so a change after approval needs a new one.
 * The host must only pass an approval that the owner gave; this module cannot see who clicked.
 */
export function installPlan(raw: Record<string, unknown>): Plan {
  const l = lang(raw);
  const refuse = (reason: Extract<Plan, { status: "refused" }>["reason"]): Plan => ({ status: "refused", reason, message: MSG[reason]![l] });
  if (typeof raw.id !== "string" || typeof raw.artifactSha256 !== "string") return refuse("invalid_request");
  const p = parseIndex(raw.index).packages.find(x => x.id === raw.id);
  if (!p) return refuse("not_found");
  if (raw.artifactSha256.toLowerCase() !== p.sha256) return refuse("tampered");
  if (p.rights.some(r => !rightOf(r))) return refuse("unknown_right");
  const c = card(p, parseInstalled(raw.installed), l);
  const a = obj(raw.approval);
  if (!a) return { status: "needs_approval", card: c };
  if (a.cardId !== c.cardId) return refuse("approval_stale");
  if (a.decision === "deny") return { status: "denied", cardId: c.cardId };
  if (a.decision !== "approve") return { status: "needs_approval", card: c };
  return { status: "approved", cardId: c.cardId, install: { id: p.id, kind: p.kind, version: p.version, sha256: p.sha256, rights: p.rights } };
}

export const CONTRACT = {
  module: "caesar-marketplace",
  actions: {
    contract: { payload: "{}", returns: "this object" },
    search: { payload: "{ index, installed?, query?, kind?: skill|plugin|module, lang? }", returns: "{ results: Row[], rejected }" },
    inspect: { payload: "{ index, installed?, id, lang? }", returns: "{ ok, package: Row & { sha256, tags, rights } } | { ok: false, error }" },
    installed: { payload: "{ index, installed, lang? }", returns: "(Row & { inCatalog, rights })[]" },
    install_plan: { payload: "{ index, installed?, id, artifactSha256, approval?: { cardId, decision: approve|deny }, lang? }", returns: "Plan" },
  },
  view: "Row { id, kind, name, version, summary, installedVersion, updateWaiting, risk: low|medium|high }. Approval card: { cardId, question, action: install|update|reinstall, risk, rights: { right, risk, text }[], sha256 }.",
  host: "Fetches the catalog and package bytes (this module has no network). Computes the package SHA-256 itself. Installs only on status approved, and only with an approval the owner gave from the card's cardId.",
} as const;

export function smoke(): boolean {
  const sha = "a".repeat(64);
  const index = [{ id: "demo", kind: "skill", name: "Demo", version: "1.0.0", summary: { en: "d", pl: "d" }, rights: ["ui:panel"], sha256: sha }];
  const ask = installPlan({ index, id: "demo", artifactSha256: sha });
  if (ask.status !== "needs_approval") return false;
  return installPlan({ index, id: "demo", artifactSha256: "b".repeat(64) }).status === "refused" &&
    installPlan({ index, id: "demo", artifactSha256: sha, approval: { cardId: ask.card.cardId, decision: "approve" } }).status === "approved";
}

export function handle(action: string, payload: unknown): unknown {
  const p = obj(payload) ?? {};
  switch (action) {
    case "contract": return CONTRACT;
    case "search": return search(p);
    case "inspect": return inspect(p);
    case "installed": return installedList(p);
    case "install_plan": return installPlan(p);
    // Never throw here: the sandbox treats a throw as a crash and the host disables the module.
    default: return { ok: false, error: "unknown_action", action };
  }
}
