// B-031..B-034: owner notes stay the owner's. Agents read within a per-agent policy, propose edits
// with a base hash, and may write only their own folder, Daily/ and Inbox/ or a note with an
// expiring, signed grant. Every malformed policy or grants file fails closed.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { BrainError, hmac, notePath, sha256, type BrainVault, type Clock } from "./vault.ts";

export type AgentPolicy = { name: string; read: string[]; write: string[] };
export type ProposalStatus = "pending" | "accepted" | "rejected" | "conflict";
export type Proposal = {
  id: string; agent: string; note: string; baseHash: string;
  title: string; diff: string; content: string; createdAt: string; status: ProposalStatus;
};
export type Grant = { id: string; agent: string; note: string; expiresAt: string; signature: string; createdAt: string };

/** `*` matches inside one path segment, `**` across segments. */
function glob(pattern: string, path: string): boolean {
  const re = new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*") + "$");
  return re.test(path);
}

/** Unified-ish line diff, enough for the Tabularium to show what a proposal changes. */
export function lineDiff(before: string, after: string): string {
  const a = before.split("\n"), b = after.split("\n");
  const out: string[] = [];
  const n = a.length, m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push(" " + a[i]); i++; j++; }
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push("-" + a[i++]);
    else out.push("+" + b[j++]);
  }
  while (i < n) out.push("-" + a[i++]);
  while (j < m) out.push("+" + b[j++]);
  return out.join("\n");
}

type AccessFile = { agents?: unknown };
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");
const writeAtomic = async (file: string, text: string) => {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.tmp-${randomUUID()}`;
  await writeFile(temp, text, { mode: 0o600 });
  await rename(temp, file);
};

export class BrainGuard {
  readonly vault: BrainVault;
  readonly clock: Clock;
  private mutex: Promise<unknown> = Promise.resolve();
  constructor(vault: BrainVault, clock?: Clock) {
    this.vault = vault;
    this.clock = clock ?? vault.clock;
  }
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const prior = this.mutex; let release!: () => void;
    this.mutex = new Promise<void>(r => (release = r));
    return prior.then(fn).finally(release) as Promise<T>;
  }
  private file(name: string) { return join(this.vault.root, ".brain", name); }
  private async readJson<T>(name: string, fallback: T): Promise<{ ok: boolean; value: T }> {
    try { return { ok: true, value: JSON.parse(await readFile(this.file(name), "utf8")) as T }; }
    catch (e: any) { return e?.code === "ENOENT" ? { ok: true, value: fallback } : { ok: false, value: fallback }; }
  }

  /** Per-agent policy. Missing file means nobody is listed; a broken file means deny everyone. */
  async access(): Promise<{ ok: boolean; agents: AgentPolicy[]; error?: string }> {
    const { ok, value } = await this.readJson<AccessFile>("agents.json", { agents: [] });
    if (!ok) return { ok: false, agents: [], error: "policy_unreadable" };
    const raw = Array.isArray((value as AccessFile)?.agents) ? (value as AccessFile).agents as unknown[] : null;
    if (!raw) return { ok: false, agents: [], error: "policy_unreadable" };
    const agents: AgentPolicy[] = [];
    for (const entry of raw) {
      const e = entry as Partial<AgentPolicy>;
      if (!e || typeof e.name !== "string" || !isStringArray(e.read) || !isStringArray(e.write))
        return { ok: false, agents: [], error: "policy_unreadable" };
      agents.push({ name: e.name, read: [...e.read], write: [...e.write] });
    }
    return { ok: true, agents };
  }
  async setAccess(agents: AgentPolicy[]): Promise<{ ok: true; agents: AgentPolicy[] }> {
    const valid = agents.every(a => typeof a?.name === "string" && a.name.trim() && isStringArray(a.read) && isStringArray(a.write));
    if (!valid) throw new BrainError("invalid_request", "access");
    await writeAtomic(this.file("agents.json"), JSON.stringify({ agents }, null, 2));
    return { ok: true, agents };
  }
  private policyFor(agents: AgentPolicy[], name: string) { return agents.find(a => a.name === name) ?? null; }

  async canRead(agent: string, rel: string): Promise<boolean> {
    const { ok, agents } = await this.access();
    if (!ok) return false;
    const policy = this.policyFor(agents, agent);
    if (!policy) return false;
    const path = notePath(rel);
    return policy.read.some(p => glob(p, path));
  }

  /** Owner notes are writable by an agent only through its own folder, Daily/ append, Inbox drop, or a grant. */
  async canWrite(agent: string, rel: string): Promise<boolean> {
    const { ok, agents } = await this.access();
    if (!ok) return false;
    const policy = this.policyFor(agents, agent);
    if (!policy) return false;
    const path = notePath(rel);
    if (path.startsWith(`agents/${agent}/`) || path.startsWith("Inbox/") || path.startsWith("Daily/")) return true;
    if (policy.write.some(p => glob(p, path))) return true;
    return (await this.activeGrants()).some(g => g.agent === agent && g.note === path);
  }

  // --- grants -------------------------------------------------------------
  private async readGrants(): Promise<{ ok: boolean; grants: Grant[] }> {
    const { ok, value } = await this.readJson<{ grants?: unknown }>("grants.json", { grants: [] });
    if (!ok) return { ok: false, grants: [] };
    const raw = Array.isArray((value as { grants?: unknown })?.grants) ? (value as { grants: unknown[] }).grants : null;
    if (!raw) return { ok: false, grants: [] };
    const key = await this.vault.key();
    const grants: Grant[] = [];
    for (const entry of raw) {
      const g = entry as Partial<Grant>;
      if (!g || typeof g.id !== "string" || typeof g.agent !== "string" || typeof g.note !== "string" ||
          typeof g.expiresAt !== "string" || typeof g.signature !== "string" || typeof g.createdAt !== "string") return { ok: false, grants: [] };
      if (hmac(key, `${g.id}\n${g.note}\n${g.agent}\n${g.expiresAt}`) !== g.signature) return { ok: false, grants: [] };
      grants.push(g as Grant);
    }
    return { ok: true, grants };
  }
  private sign(grant: Omit<Grant, "signature">, key: string) {
    return hmac(key, `${grant.id}\n${grant.note}\n${grant.agent}\n${grant.expiresAt}`);
  }
  /** A broken grants file grants nothing, ever. */
  async activeGrants(): Promise<Grant[]> {
    const { ok, grants } = await this.readGrants();
    if (!ok) return [];
    const now = this.clock().getTime();
    return grants.filter(g => Date.parse(g.expiresAt) > now);
  }
  async listGrants(): Promise<{ ok: boolean; grants: (Grant & { expired: boolean })[] }> {
    const { ok, grants } = await this.readGrants();
    const now = this.clock().getTime();
    return { ok, grants: grants.map(g => ({ ...g, expired: Date.parse(g.expiresAt) <= now })) };
  }
  async grant(input: { agent: string; note: string; minutes: number }): Promise<Grant> {
    const note = notePath(input.note);
    const agent = String(input.agent ?? "").trim();
    if (!agent || !Number.isFinite(input.minutes) || input.minutes <= 0 || input.minutes > 24 * 60)
      throw new BrainError("invalid_request", "grant");
    if (!(await this.vault.read(note))) throw new BrainError("not_found", note);
    return this.lock(async () => {
      const { ok, grants } = await this.readGrants();
      if (!ok) throw new BrainError("policy_unreadable", "grants.json");
      const unsigned = {
        id: randomUUID(), agent, note,
        createdAt: this.clock().toISOString(),
        expiresAt: new Date(this.clock().getTime() + input.minutes * 60_000).toISOString(),
      };
      const grant: Grant = { ...unsigned, signature: this.sign(unsigned, await this.vault.key()) };
      await writeAtomic(this.file("grants.json"), JSON.stringify({ grants: [...grants, grant] }, null, 2));
      return grant;
    });
  }
  async revokeGrant(id: string): Promise<boolean> {
    return this.lock(async () => {
      const { ok, grants } = await this.readGrants();
      if (!ok) throw new BrainError("policy_unreadable", "grants.json");
      const next = grants.filter(g => g.id !== id);
      if (next.length === grants.length) return false;
      await writeAtomic(this.file("grants.json"), JSON.stringify({ grants: next }, null, 2));
      return true;
    });
  }

  // --- proposals ----------------------------------------------------------
  private async readProposals(): Promise<Proposal[]> {
    const { ok, value } = await this.readJson<{ proposals?: unknown }>("proposals.json", { proposals: [] });
    if (!ok) return [];
    return Array.isArray((value as { proposals?: unknown })?.proposals) ? (value as { proposals: Proposal[] }).proposals : [];
  }
  private async saveProposals(proposals: Proposal[]) {
    await writeAtomic(this.file("proposals.json"), JSON.stringify({ proposals }, null, 2));
  }
  async listProposals(status?: ProposalStatus): Promise<Proposal[]> {
    const all = await this.readProposals();
    return (status ? all.filter(p => p.status === status) : all).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async proposal(id: string): Promise<Proposal | null> { return (await this.readProposals()).find(p => p.id === id) ?? null; }

  /** brain_propose: stores the full proposed note plus its base hash and a diff. Writes no note. */
  async propose(agent: string, rel: string, content: string): Promise<Proposal> {
    const note = notePath(rel);
    if (!(await this.canRead(agent, note))) throw new BrainError("denied", `${agent}:${note}`);
    const current = await this.vault.read(note);
    if (!current) throw new BrainError("not_found", note);
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > 512 * 1024) throw new BrainError("invalid_request", "content");
    return this.lock(async () => {
      const proposals = await this.readProposals();
      const proposal: Proposal = {
        id: randomUUID(), agent, note, baseHash: current.hash,
        title: current.title, diff: lineDiff(current.content, content), content,
        createdAt: this.clock().toISOString(), status: "pending",
      };
      proposals.push(proposal);
      await this.saveProposals(proposals);
      return proposal;
    });
  }

  /** Owner-initiated or migration proposal: works for both new notes and updates to existing notes. Writes no note. */
  async createProposal(input: { agent: string; note: string; content: string; title?: string }): Promise<Proposal> {
    const agent = String(input.agent ?? "").trim() || "migration";
    const note = notePath(input.note);
    if (typeof input.content !== "string" || Buffer.byteLength(input.content, "utf8") > 512 * 1024) {
      throw new BrainError("invalid_request", "content");
    }
    const current = await this.vault.read(note);
    const derivedTitle =
      input.title?.trim() ||
      current?.title ||
      input.content.match(/^#\s+(.+)$/m)?.[1]?.trim() ||
      note.slice(note.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    return this.lock(async () => {
      const proposals = await this.readProposals();
      const proposal: Proposal = {
        id: randomUUID(),
        agent,
        note,
        baseHash: current?.hash ?? "",
        title: derivedTitle,
        diff: lineDiff(current?.content ?? "", input.content),
        content: input.content,
        createdAt: this.clock().toISOString(),
        status: "pending",
      };
      proposals.push(proposal);
      await this.saveProposals(proposals);
      return proposal;
    });
  }

  /** Accept applies only when the note still has the proposal's base hash; otherwise it marks a conflict. */
  async accept(id: string): Promise<{ proposal: Proposal; applied: boolean }> {
    return this.lock(async () => {
      const proposals = await this.readProposals();
      const proposal = proposals.find(p => p.id === id);
      if (!proposal) throw new BrainError("not_found", id);
      if (proposal.status !== "pending") throw new BrainError("invalid_request", `status:${proposal.status}`);
      const current = await this.vault.read(proposal.note);
      const isNewNote = proposal.baseHash === "";
      if (isNewNote ? current !== null : (!current || current.hash !== proposal.baseHash)) {
        proposal.status = "conflict";
        await this.saveProposals(proposals);
        return { proposal: { ...proposal }, applied: false };
      }
      await this.vault.write(proposal.note, proposal.content, { writer: "owner" });
      proposal.status = "accepted";
      await this.saveProposals(proposals);
      return { proposal: { ...proposal }, applied: true };
    });
  }
  async reject(id: string): Promise<Proposal> {
    return this.lock(async () => {
      const proposals = await this.readProposals();
      const proposal = proposals.find(p => p.id === id);
      if (!proposal) throw new BrainError("not_found", id);
      if (proposal.status !== "pending") throw new BrainError("invalid_request", `status:${proposal.status}`);
      proposal.status = "rejected";
      await this.saveProposals(proposals);
      return { ...proposal };
    });
  }
  /** Owner note hash helper used by the UI to detect a stale editor. */
  async hashOf(rel: string): Promise<string | null> { return (await this.vault.read(rel))?.hash ?? null; }
}

export const noteHash = (content: string) => sha256(content);
