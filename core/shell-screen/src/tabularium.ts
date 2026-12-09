// Slice 3 Tabularium: the "needs you" front end for the Brain. It shows what an agent proposed,
// grants, the real-link memory map and sync state. Standalone (no imports) so it is served as-is.
type Lang = "en" | "pl";

export type BrainProposal = {
  id: string; agent: string; note: string; baseHash: string; title: string;
  diff: string; content: string; createdAt: string; status: "pending" | "accepted" | "rejected" | "conflict";
};
export type BrainGrant = { id: string; agent: string; note: string; expiresAt: string; expired?: boolean };
export type BrainGraph = { nodes: { id: string; title: string }[]; edges: { from: string; to: string }[] };
export type BrainSyncStatus = { role: "source" | "peer"; device: string; peerRoot: string | null; queue: number };
export type BrainNote = { path: string; title: string; tags: string[]; links: string[] };

const dict: Record<Lang, Record<string, string>> = {
  en: {
    panel: "Brain", needs: "Needs you", proposals: "Proposals", noProposals: "Nothing is waiting for your decision.",
    grants: "Edit grants", noGrants: "No agent may edit an owner note right now.", revoke: "Revoke", accept: "Accept", reject: "Reject",
    grantTitle: "Grant a timed edit", agent: "Agent", note: "Note", minutes: "Minutes", grant: "Grant",
    map: "Memory map", mapEmpty: "No real [[links]] yet. Notes without links have no edges.", edges: "edges", nodes: "notes",
    inbox: "Inbox", inboxEmpty: "The inbox is empty.", sync: "Sync", role: "Role", device: "Device", peer: "Peer folder",
    runSync: "Sync now", queued: "queued writes", source: "Source of truth", peerRole: "Peer", conflict: "conflict",
    conflictNote: "This note changed after the proposal; accept again from the fresh version.", loadFailed: "Could not load the Brain.",
    expired: "expired", until: "until", by: "by", syncDone: "Sync finished", syncBlocked: "Sync stopped: a note looks like a secret.",
  },
  pl: {
    panel: "Mózg", needs: "Czeka na Ciebie", proposals: "Propozycje", noProposals: "Nic nie czeka na Twoją decyzję.",
    grants: "Zgody na edycję", noGrants: "Żaden agent nie może teraz edytować notatki właściciela.", revoke: "Cofnij", accept: "Przyjmij", reject: "Odrzuć",
    grantTitle: "Daj czasową zgodę na edycję", agent: "Agent", note: "Notatka", minutes: "Minuty", grant: "Daj zgodę",
    map: "Mapa pamięci", mapEmpty: "Brak prawdziwych [[linków]]. Notatka bez linków nie ma krawędzi.", edges: "krawędzi", nodes: "notatek",
    inbox: "Skrzynka", inboxEmpty: "Skrzynka jest pusta.", sync: "Synchronizacja", role: "Rola", device: "Urządzenie", peer: "Katalog drugiej kopii",
    runSync: "Synchronizuj", queued: "zapisów w kolejce", source: "Źródło prawdy", peerRole: "Kopia", conflict: "konflikt",
    conflictNote: "Notatka zmieniła się po złożeniu propozycji; przyjmij ponownie z nowej wersji.", loadFailed: "Nie udało się wczytać Mózgu.",
    expired: "wygasła", until: "do", by: "od", syncDone: "Synchronizacja zakończona", syncBlocked: "Synchronizacja zatrzymana: notatka wygląda na sekret.",
  },
};

export const safe = (text: string) =>
  String(text).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const t = (lang: Lang, key: string) => dict[lang][key] ?? key;

export function renderProposals(proposals: BrainProposal[], lang: Lang, now = Date.now()): string {
  if (!proposals.length) return `<p class="tab-empty">${safe(t(lang, "noProposals"))}</p>`;
  return proposals.map(p => {
    const stale = p.status === "conflict";
    return `<article class="tab-card${stale ? " tab-stale" : ""}" data-proposal="${safe(p.id)}">
      <header><strong>${safe(p.title || p.note)}</strong>
        <span class="tab-meta">${safe(t(lang, "by"))} ${safe(p.agent)} · ${safe(new Date(p.createdAt).toLocaleString())}</span></header>
      <p class="tab-path">${safe(p.note)}</p>
      <pre class="tab-diff" aria-label="diff">${safe(p.diff)}</pre>
      ${stale ? `<p class="tab-warn">${safe(t(lang, "conflictNote"))}</p>` : ""}
      <div class="tab-actions">
        <button type="button" class="button primary" data-accept="${safe(p.id)}">${safe(t(lang, "accept"))}</button>
        <button type="button" class="button secondary" data-reject="${safe(p.id)}">${safe(t(lang, "reject"))}</button>
      </div>
    </article>`;
  }).join("");
}

export function renderGrants(grants: BrainGrant[], lang: Lang, now = Date.now()): string {
  const active = grants.filter(g => !g.expired && Date.parse(g.expiresAt) > now);
  if (!active.length) return `<p class="tab-empty">${safe(t(lang, "noGrants"))}</p>`;
  return `<ul class="tab-list">${active.map(g => `<li data-grant="${safe(g.id)}">
    <span><strong>${safe(g.agent)}</strong> · ${safe(g.note)}</span>
    <span class="tab-meta">${safe(t(lang, "until"))} ${safe(new Date(g.expiresAt).toLocaleString())}</span>
    <button type="button" class="mini-btn" data-revoke="${safe(g.id)}">${safe(t(lang, "revoke"))}</button>
  </li>`).join("")}</ul>`;
}

export function renderMap(graph: BrainGraph, lang: Lang, limit = 80): string {
  if (!graph.edges.length) return `<p class="tab-empty">${safe(t(lang, "mapEmpty"))}</p>`;
  const byId = new Map(graph.nodes.map(n => [n.id, n.title]));
  const edges = graph.edges.slice(0, limit).map(e =>
    `<li><span>${safe(byId.get(e.from) ?? e.from)}</span><span class="tab-arrow">→</span><span>${safe(byId.get(e.to) ?? e.to)}</span></li>`).join("");
  const more = graph.edges.length > limit ? `<p class="tab-meta">+${graph.edges.length - limit}</p>` : "";
  return `<p class="tab-meta">${graph.nodes.length} ${safe(t(lang, "nodes"))} · ${graph.edges.length} ${safe(t(lang, "edges"))}</p>
    <ul class="tab-list tab-edges">${edges}</ul>${more}`;
}

export function renderInbox(notes: BrainNote[], lang: Lang): string {
  if (!notes.length) return `<p class="tab-empty">${safe(t(lang, "inboxEmpty"))}</p>`;
  return `<ul class="tab-list">${notes.map(n => `<li><span>${safe(n.title)}</span><span class="tab-meta">${safe(n.path)}</span></li>`).join("")}</ul>`;
}

export type TabulariumState = {
  proposals: BrainProposal[]; grants: BrainGrant[]; graph: BrainGraph; inbox: BrainNote[]; sync: BrainSyncStatus | null; error: string | null;
};
export const createTabulariumState = (): TabulariumState => ({ proposals: [], grants: [], graph: { nodes: [], edges: [] }, inbox: [], sync: null, error: null });

export function renderNeeds(state: TabulariumState, lang: Lang): string {
  const pending = state.proposals.filter(p => p.status === "pending").length;
  const conflicts = state.proposals.filter(p => p.status === "conflict").length;
  return `<span class="tab-count">${pending} ${safe(t(lang, "proposals")).toLowerCase()}</span>` +
    (conflicts ? ` <span class="tab-badge">${conflicts} ${safe(t(lang, "conflict"))}</span>` : "") +
    (state.sync?.queue ? ` <span class="tab-badge">${state.sync.queue} ${safe(t(lang, "queued"))}</span>` : "");
}

// --- browser wiring -------------------------------------------------------
// Shortcut: one polling-free refresh per visit and per action; upgrade to events if the shell gets a bus.
type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export function wireTabularium(fetchImpl: Fetcher = (input, init) => fetch(input, init)): void {
  const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
  const view = byId("brainView");
  if (!view) return;
  const lang = (): Lang => (document.documentElement.lang === "pl" ? "pl" : "en");
  const state = createTabulariumState();
  const el = {
    needs: byId<HTMLElement>("tabNeeds"), proposals: byId<HTMLElement>("tabProposals"),
    grants: byId<HTMLElement>("tabGrants"), map: byId<HTMLElement>("tabMap"),
    inbox: byId<HTMLElement>("tabInbox"), sync: byId<HTMLElement>("tabSync"),
    error: byId<HTMLElement>("tabError"),
  };
  const labels = () => {
    const pl = lang() === "pl";
    byId<HTMLElement>("tabGrantTitle")!.textContent = pl ? "Daj czasową zgodę na edycję" : "Grant a timed edit";
    byId<HTMLElement>("tabGrantSubmit")!.textContent = pl ? "Daj zgodę" : "Grant";
    byId<HTMLElement>("tabSyncTitle")!.textContent = pl ? "Synchronizacja" : "Sync";
    byId<HTMLElement>("tabRunSync")!.textContent = pl ? "Synchronizuj" : "Sync now";
  };

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetchImpl(`/api/brain${path}`, init);
    let data: Record<string, unknown>;
    try { data = await res.json() as Record<string, unknown>; } catch { throw new Error("invalid_response"); }
    if (!res.ok || data.ok === false) throw new Error(String(data.error ?? "request_failed"));
    return data as T;
  }

  async function refresh(): Promise<void> {
    try {
      const [proposals, grants, graph, inbox, sync] = await Promise.all([
        request<{ proposals: BrainProposal[] }>("/proposals"),
        request<{ grants: BrainGrant[] }>("/grants"),
        request<BrainGraph>("/graph"),
        request<{ notes: BrainNote[] }>("/notes?dir=Inbox"),
        request<BrainSyncStatus>("/sync/status"),
      ]);
      state.proposals = proposals.proposals; state.grants = grants.grants;
      state.graph = { nodes: graph.nodes ?? [], edges: graph.edges ?? [] };
      state.inbox = inbox.notes; state.sync = sync; state.error = null;
    } catch (error) {
      state.error = String((error as Error).message || error);
    }
    render();
  }

  function render(): void {
    const pl = lang();
    if (state.error) {
      el.error!.textContent = dict[pl].loadFailed + " " + state.error;
      el.error!.classList.remove("hidden");
    } else el.error!.classList.add("hidden");
    el.needs!.innerHTML = renderNeeds(state, pl);
    el.proposals!.innerHTML = renderProposals(state.proposals.filter(p => p.status === "pending" || p.status === "conflict"), pl);
    el.grants!.innerHTML = renderGrants(state.grants, pl);
    el.map!.innerHTML = renderMap(state.graph, pl);
    el.inbox!.innerHTML = renderInbox(state.inbox, pl);
    el.sync!.innerHTML = state.sync
      ? `<p class="tab-meta">${safe(state.sync.role === "peer" ? dict[pl].peerRole : dict[pl].source)} · ${safe(state.sync.device)} · ${state.sync.queue} ${safe(dict[pl].queued)}</p>`
      : "";
    labels();
  }

  view.addEventListener("click", async (event) => {
    const target = event.target as HTMLElement;
    const accept = target.closest<HTMLElement>("[data-accept]")?.dataset.accept;
    const reject = target.closest<HTMLElement>("[data-reject]")?.dataset.reject;
    const revoke = target.closest<HTMLElement>("[data-revoke]")?.dataset.revoke;
    try {
      if (accept) await request(`/proposals/${encodeURIComponent(accept)}/accept`, { method: "POST" });
      else if (reject) await request(`/proposals/${encodeURIComponent(reject)}/reject`, { method: "POST" });
      else if (revoke) await request(`/grants/${encodeURIComponent(revoke)}`, { method: "DELETE" });
      else return;
    } catch { /* a failed action leaves the list readable; refresh shows the truth */ }
    await refresh();
  });

  byId<HTMLFormElement>("tabGrantForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const agent = byId<HTMLInputElement>("tabGrantAgent")!.value.trim();
    const note = byId<HTMLInputElement>("tabGrantNote")!.value.trim();
    const minutes = Number(byId<HTMLInputElement>("tabGrantMinutes")!.value || 60);
    if (!agent || !note) return;
    try {
      await request("/grants", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent, note, minutes }) });
      (event.target as HTMLFormElement).reset();
    } catch { /* shown on refresh */ }
    await refresh();
  });

  byId("tabRunSync")?.addEventListener("click", async () => {
    try { await request("/sync/run", { method: "POST" }); } catch { /* reported on refresh */ }
    await refresh();
  });
  byId("navBrain")?.addEventListener("click", () => void refresh());
  byId("navBrain")?.addEventListener("brain-tab-open", () => void refresh());
  byId("language")?.addEventListener("click", () => setTimeout(() => void refresh(), 0));
  if (!view.classList.contains("hidden")) void refresh();
}

if (typeof document !== "undefined" && document.getElementById("brainView")) wireTabularium();
