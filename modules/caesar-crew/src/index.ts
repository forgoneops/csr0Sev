import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export interface CrewRoleDefinition {
  id: string;
  name: { en: string; pl: string };
  skills: Array<{ id: string; summary: string; tokens: number }>;
  defaultBudgetTokens: number;
}

export interface CrewMember {
  id: string;
  name: string;
  roleId: string;
  connectorId: string;
  room: "lair" | "audience";
  status: "active" | "retired";
  budgetTokens: number;
  memory: string[];
  history: Array<{ at: string; event: string }>;
  createdAt: string;
  updatedAt: string;
  retiredAt?: string;
}

export interface CrewState {
  version: 1;
  roles: CrewRoleDefinition[];
  members: CrewMember[];
}

export const ROSTER_START = "<!-- CAESAR:CREW:START -->";
export const ROSTER_END = "<!-- CAESAR:CREW:END -->";

export function defaultRoles(): CrewRoleDefinition[] {
  return [
    {
      id: "operator",
      name: { en: "Primary Operator", pl: "Główny Operator" },
      skills: [
        { id: "triage", summary: "Triage tasks and coordinate crew", tokens: 120 },
        { id: "briefing", summary: "Prepare concise daily summaries", tokens: 90 },
      ],
      defaultBudgetTokens: 8000,
    },
    {
      id: "builder",
      name: { en: "Builder", pl: "Budowniczy" },
      skills: [
        { id: "typescript", summary: "Write strict TypeScript and Bun tests", tokens: 180 },
        { id: "ui-evolved", summary: "Preserve Evolved look and responsive layout", tokens: 140 },
      ],
      defaultBudgetTokens: 12000,
    },
    {
      id: "reviewer",
      name: { en: "Reviewer", pl: "Recenzent" },
      skills: [
        { id: "diff-audit", summary: "Check regressions, edge cases, and security", tokens: 150 },
      ],
      defaultBudgetTokens: 8000,
    },
    {
      id: "researcher",
      name: { en: "Researcher", pl: "Badacz" },
      skills: [
        { id: "evidence", summary: "Cite exact files, commands, and sources", tokens: 110 },
      ],
      defaultBudgetTokens: 10000,
    },
  ];
}

/**
 * A-037: Keeps crew roster knowledge current inside a managed block.
 * Repeated sync adds NO second copy and preserves all owner edits outside the block.
 */
export function syncRosterManagedBlock(existingPrompt: string, members: readonly CrewMember[]): string {
  const active = members.filter((m) => m.status === "active");
  const lines = [
    ROSTER_START,
    "## Active Crew Roster",
    ...(active.length
      ? active.map((m) => `- ${m.name} (${m.roleId}, connector: ${m.connectorId}, room: ${m.room})`)
      : ["- (no active crew members)"]),
    ROSTER_END,
  ];
  const block = lines.join("\n");
  const startIdx = existingPrompt.indexOf(ROSTER_START);
  const endIdx = existingPrompt.indexOf(ROSTER_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingPrompt.slice(0, startIdx);
    const after = existingPrompt.slice(endIdx + ROSTER_END.length);
    return `${before}${block}${after}`;
  }
  const trimmed = existingPrompt.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

export interface CrewStoreOptions {
  filePath?: string;
  clock?: () => Date;
  defaultConnectorId?: () => string;
}

/**
 * A-036, A-037, A-038, A-220: Crew roles library, hire with clean memory,
 * rename, retire/restore without deleting, managed roster sync, per-role skills & token budget.
 */
export class CrewStore {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private readonly defaultConnectorId?: () => string;
  private state: CrewState = { version: 1, roles: defaultRoles(), members: [] };
  private loaded = false;

  constructor(options: CrewStoreOptions = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
    this.defaultConnectorId = options.defaultConnectorId;
  }

  async load(): Promise<CrewState> {
    if (this.loaded) return structuredClone(this.state);
    if (this.filePath) {
      try {
        const raw = await readFile(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<CrewState>;
        this.state = {
          version: 1,
          roles: Array.isArray(parsed.roles) && parsed.roles.length > 0 ? parsed.roles : defaultRoles(),
          members: Array.isArray(parsed.members) ? parsed.members : [],
        };
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      }
    }
    this.loaded = true;
    return structuredClone(this.state);
  }

  private async save(): Promise<void> {
    if (!this.filePath) return;
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${randomUUID()}`;
    let fh: Awaited<ReturnType<typeof open>> | undefined;
    try {
      fh = await open(tmp, "wx", 0o600);
      await fh.writeFile(JSON.stringify(this.state, null, 2));
      await fh.sync();
      await fh.close();
      fh = undefined;
      await rename(tmp, this.filePath);
    } catch (err) {
      try {
        await fh?.close();
      } catch {}
      try {
        await rm(tmp, { force: true });
      } catch {}
      throw err;
    }
  }

  async getState(): Promise<CrewState> {
    await this.load();
    return structuredClone(this.state);
  }

  /** A-036: every newly hired agent starts with a clean memory (empty memory & history). */
  async hire(input: { name: string; roleId: string; connectorId?: string; room?: "lair" | "audience" }): Promise<CrewMember> {
    await this.load();
    const name = input.name.trim();
    if (!name) throw new Error("empty_name");
    const role = this.state.roles.find((r) => r.id === input.roleId);
    if (!role) throw new Error("unknown_role");
    const now = this.clock().toISOString();
    const member: CrewMember = {
      id: randomUUID(),
      name,
      roleId: role.id,
      connectorId: input.connectorId?.trim() || this.defaultConnectorId?.()?.trim() || "primary",
      room: input.room ?? "lair",
      status: "active",
      budgetTokens: role.defaultBudgetTokens,
      memory: [],
      history: [],
      createdAt: now,
      updatedAt: now,
    };
    this.state.members.push(member);
    await this.save();
    return structuredClone(member);
  }

  async rename(id: string, name: string): Promise<CrewMember | null> {
    await this.load();
    const trimmed = name.trim();
    if (!trimmed) throw new Error("empty_name");
    const member = this.state.members.find((m) => m.id === id);
    if (!member) return null;
    member.name = trimmed;
    member.updatedAt = this.clock().toISOString();
    member.history.push({ at: member.updatedAt, event: `renamed:${trimmed}` });
    await this.save();
    return structuredClone(member);
  }

  async recordMemory(id: string, note: string): Promise<CrewMember | null> {
    await this.load();
    const member = this.state.members.find((m) => m.id === id);
    if (!member) return null;
    const now = this.clock().toISOString();
    member.memory.push(note);
    member.history.push({ at: now, event: `memory:${note}` });
    member.updatedAt = now;
    await this.save();
    return structuredClone(member);
  }

  /** A-036: retire without deleting; restore keeps history intact. */
  async retire(id: string): Promise<CrewMember | null> {
    await this.load();
    const member = this.state.members.find((m) => m.id === id);
    if (!member) return null;
    const now = this.clock().toISOString();
    member.status = "retired";
    member.retiredAt = now;
    member.updatedAt = now;
    member.history.push({ at: now, event: "retired" });
    await this.save();
    return structuredClone(member);
  }

  async restore(id: string): Promise<CrewMember | null> {
    await this.load();
    const member = this.state.members.find((m) => m.id === id);
    if (!member) return null;
    const now = this.clock().toISOString();
    member.status = "active";
    member.retiredAt = undefined;
    member.updatedAt = now;
    member.history.push({ at: now, event: "restored" });
    await this.save();
    return structuredClone(member);
  }

  /** A-038: returns ONLY this agent's role skills and explicit token total. */
  async buildRoleTurnContext(id: string): Promise<{
    agentId: string;
    roleId: string;
    skills: Array<{ id: string; summary: string; tokens: number }>;
    tokenTotal: number;
    budgetTokens: number;
  } | null> {
    await this.load();
    const member = this.state.members.find((m) => m.id === id);
    if (!member) return null;
    const role = this.state.roles.find((r) => r.id === member.roleId);
    const skills = role ? structuredClone(role.skills) : [];
    const tokenTotal = skills.reduce((sum, s) => sum + s.tokens, 0);
    return {
      agentId: member.id,
      roleId: member.roleId,
      skills,
      tokenTotal,
      budgetTokens: member.budgetTokens,
    };
  }
}

export function smoke(): boolean {
  return typeof CrewStore === "function" && typeof syncRosterManagedBlock === "function";
}

export async function handle(action: string, payload: Record<string, unknown> | null): Promise<unknown> {
  const store = new CrewStore();
  if (action === "ping") return { module: "caesar-crew", ok: true };
  if (action === "sync_roster" && typeof payload?.prompt === "string") {
    const state = await store.getState();
    return { prompt: syncRosterManagedBlock(payload.prompt, state.members) };
  }
  return { module: "caesar-crew", action, state: await store.getState() };
}
