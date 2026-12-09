// B-041: the curator only proposes, and only when the owner has been quiet for a while and enough
// changed. Below the gate it does nothing at all.
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { BrainError, type BrainVault, type Clock } from "./vault.ts";
import type { BrainGuard, Proposal } from "./guard.ts";

export type CuratorConfig = { quietMinutes: number; minChanged: number; maxProposals: number };
export type CuratorStatus = { ran: boolean; reason?: string; changed: number; quietFor: number; config: CuratorConfig; lastScan: string | null; dismissed: string[] };

const DEFAULTS: CuratorConfig = { quietMinutes: 15, minChanged: 3, maxProposals: 10 };

export class BrainCurator {
  readonly vault: BrainVault;
  readonly guard: BrainGuard;
  readonly clock: Clock;
  constructor(vault: BrainVault, guard: BrainGuard, clock?: Clock) {
    this.vault = vault; this.guard = guard; this.clock = clock ?? vault.clock;
  }
  private file() { return join(this.vault.root, ".brain", "curator.json"); }
  private async load(): Promise<{ lastScan: string | null; dismissed: string[]; config: CuratorConfig }> {
    try {
      const raw = JSON.parse(await readFile(this.file(), "utf8"));
      return {
        lastScan: typeof raw?.lastScan === "string" ? raw.lastScan : null,
        dismissed: Array.isArray(raw?.dismissed) ? raw.dismissed.filter((x: unknown) => typeof x === "string") : [],
        config: { ...DEFAULTS, ...(raw?.config && typeof raw.config === "object" ? raw.config : {}) },
      };
    } catch { return { lastScan: null, dismissed: [], config: { ...DEFAULTS } }; }
  }
  private async save(data: { lastScan: string | null; dismissed: string[]; config: CuratorConfig }) {
    const temp = `${this.file()}.tmp-${randomUUID()}`;
    await writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
    await rename(temp, this.file());
  }

  async status(): Promise<CuratorStatus> {
    const { lastScan, dismissed, config } = await this.load();
    const notes = await this.vault.list();
    const newest = notes.reduce((max, n) => Math.max(max, Date.parse(n.mtime)), 0);
    const quietFor = newest ? Math.max(0, Math.round((this.clock().getTime() - newest) / 60_000)) : 0;
    const changed = lastScan ? notes.filter(n => Date.parse(n.mtime) > Date.parse(lastScan)).length : notes.length;
    return { ran: false, changed, quietFor, config, lastScan, dismissed };
  }

  /** Gate first, then proposals only: nothing in the vault is touched by the curator itself. */
  async scan(): Promise<{ ran: boolean; reason?: string; proposals: Proposal[] }> {
    const { lastScan, dismissed, config } = await this.load();
    const status = await this.status();
    if (status.quietFor < config.quietMinutes) return { ran: false, reason: "not_quiet", proposals: [] };
    if (status.changed < config.minChanged) return { ran: false, reason: "too_few_changes", proposals: [] };

    const notes = (await this.vault.list()).filter(n => !n.path.startsWith("Inbox/") && !n.path.startsWith("Daily/") && !n.path.startsWith("agents/"));
    const proposed: Proposal[] = [];
    const seen = new Set<string>();
    for (const source of notes) {
      if (proposed.length >= config.maxProposals) break;
      const sourceNote = await this.vault.read(source.path);
      if (!sourceNote || sourceNote.tags.length < 2) continue;
      for (const target of notes) {
        if (proposed.length >= config.maxProposals) break;
        if (target.path === source.path || sourceNote.links.some(l => l.toLowerCase() === target.title.toLowerCase())) continue;
        const shared = target.tags.filter(t => sourceNote.tags.includes(t));
        if (shared.length < 2) continue;
        if ([...seen].some(key => key === `${source.path}\u0000${target.path}`)) continue;
        seen.add(`${source.path}\u0000${target.path}`);
        const next = `${sourceNote.content.replace(/\n*$/, "\n")}\n[[${target.path.replace(/\.md$/, "")}]]\n`;
        try {
          const proposal = await this.guard.propose("curator", source.path, next);
          if (dismissed.includes(proposal.id)) continue;
          proposed.push(proposal);
        } catch (e) {
          if (!(e instanceof BrainError)) throw e;
        }
      }
    }
    await this.save({ lastScan: this.clock().toISOString(), dismissed, config });
    return { ran: true, proposals: proposed };
  }

  async dismiss(id: string): Promise<void> {
    const data = await this.load();
    if (!data.dismissed.includes(id)) data.dismissed.push(id);
    await this.save(data);
  }
}
