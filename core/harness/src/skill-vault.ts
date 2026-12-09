import type { ToolRisk } from "./types.ts";

export const SKILL_GROUPS = [
  "code-build",
  "security-audit",
  "ui-design",
  "desktop-os",
  "business",
  "research",
  "ops-deploy",
  "general",
] as const;

export type SkillGroup = (typeof SKILL_GROUPS)[number];

const SKILL_GROUP_SET = new Set<string>(SKILL_GROUPS);
const VALID_RISKS = new Set<string>(["read", "write", "exec"]);

export class SkillVaultError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SkillVaultError";
    this.code = code;
  }
}

export interface SkillEntry {
  id: string;
  title: string;
  group: SkillGroup;
  tags: string[];
  trigger: string;
  risk: ToolRisk;
  tokenCost: number;
  body: string;
  source?: string;
}

export interface SkillSummary {
  id: string;
  title: string;
  trigger: string;
  risk: ToolRisk;
  tokenCost: number;
}

export interface SkillGroupSummary {
  group: SkillGroup;
  count: number;
  skills: SkillSummary[];
}

export interface SkillRouteOptions {
  sessionId?: string;
  group?: SkillGroup;
  maxResults?: number;
  tokenBudget?: number;
}

export interface SkillRouteResult {
  matched: SkillEntry[];
  skippedAlreadyLoaded: string[];
  totalTokens: number;
}

export function isSkillGroup(value: unknown): value is SkillGroup {
  return typeof value === "string" && SKILL_GROUP_SET.has(value);
}

function tokenize(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
  return Array.from(new Set(tokens));
}

function cloneEntry(entry: SkillEntry): SkillEntry {
  return {
    id: entry.id,
    title: entry.title,
    group: entry.group,
    tags: [...entry.tags],
    trigger: entry.trigger,
    risk: entry.risk,
    tokenCost: entry.tokenCost,
    body: entry.body,
    ...(entry.source !== undefined ? { source: entry.source } : {}),
  };
}

function scoreSkill(intentLower: string, intentTokens: Set<string>, skill: SkillEntry): number {
  let score = 0;

  const triggerLower = skill.trigger.trim().toLowerCase();
  if (triggerLower && intentLower.includes(triggerLower)) {
    score += 10;
  }

  for (const tag of skill.tags) {
    const tagLower = tag.toLowerCase();
    if (!tagLower) continue;
    if (intentTokens.has(tagLower) || (tagLower.length >= 3 && intentLower.includes(tagLower))) {
      score += 5;
      continue;
    }
    const tagTokens = tokenize(tagLower);
    for (const token of tagTokens) {
      if (intentTokens.has(token)) {
        score += 3;
      }
    }
  }

  for (const token of tokenize(skill.trigger)) {
    if (intentTokens.has(token)) {
      score += 3;
    }
  }

  for (const token of tokenize(skill.title)) {
    if (intentTokens.has(token)) {
      score += 2;
    }
  }

  for (const token of tokenize(skill.id)) {
    if (intentTokens.has(token)) {
      score += 2;
    }
  }

  return score;
}

export class SkillVault {
  private readonly skills = new Map<string, SkillEntry>();
  private readonly sessionLoaded = new Map<string, Set<string>>();

  register(entry: SkillEntry): SkillEntry {
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) {
      throw new SkillVaultError("invalid_skill_id", "Skill id must be a non-empty string.");
    }

    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    if (!title) {
      throw new SkillVaultError("invalid_skill_title", "Skill title must be a non-empty string.");
    }

    if (!isSkillGroup(entry.group)) {
      throw new SkillVaultError(
        "invalid_skill_group",
        `Skill group must be one of: ${SKILL_GROUPS.join(", ")}.`,
      );
    }

    if (typeof entry.risk !== "string" || !VALID_RISKS.has(entry.risk)) {
      throw new SkillVaultError("invalid_skill_risk", "Skill risk must be read, write, or exec.");
    }

    if (
      typeof entry.tokenCost !== "number" ||
      !Number.isFinite(entry.tokenCost) ||
      entry.tokenCost < 0
    ) {
      throw new SkillVaultError(
        "invalid_token_cost",
        "Skill tokenCost must be a non-negative finite number.",
      );
    }

    if (typeof entry.trigger !== "string" || !entry.trigger.trim()) {
      throw new SkillVaultError(
        "invalid_skill_trigger",
        "Skill trigger must be a non-empty string.",
      );
    }

    if (typeof entry.body !== "string") {
      throw new SkillVaultError("invalid_skill_body", "Skill body must be a string.");
    }

    const tags = Array.isArray(entry.tags)
      ? Array.from(
          new Set(
            entry.tags
              .filter((tag): tag is string => typeof tag === "string")
              .map((tag) => tag.trim())
              .filter(Boolean),
          ),
        )
      : [];

    const source =
      typeof entry.source === "string" && entry.source.trim() ? entry.source.trim() : undefined;

    const stored: SkillEntry = {
      id,
      title,
      group: entry.group,
      tags,
      trigger: entry.trigger.trim(),
      risk: entry.risk,
      tokenCost: Math.floor(entry.tokenCost),
      body: entry.body,
      ...(source !== undefined ? { source } : {}),
    };

    this.skills.set(id, stored);
    return cloneEntry(stored);
  }

  unregister(id: string): boolean {
    const deleted = this.skills.delete(id);
    if (deleted) {
      for (const loaded of this.sessionLoaded.values()) {
        loaded.delete(id);
      }
    }
    return deleted;
  }

  get(id: string): SkillEntry | undefined {
    const found = this.skills.get(id);
    return found ? cloneEntry(found) : undefined;
  }

  listByGroup(group?: SkillGroup): SkillEntry[] {
    if (group !== undefined && !isSkillGroup(group)) {
      throw new SkillVaultError(
        "invalid_skill_group",
        `Skill group must be one of: ${SKILL_GROUPS.join(", ")}.`,
      );
    }

    const out: SkillEntry[] = [];
    for (const skill of this.skills.values()) {
      if (group === undefined || skill.group === group) {
        out.push(cloneEntry(skill));
      }
    }
    return out;
  }

  getGroupIndex(): SkillGroupSummary[] {
    const buckets = new Map<SkillGroup, SkillSummary[]>();
    for (const skill of this.skills.values()) {
      let bucket = buckets.get(skill.group);
      if (!bucket) {
        bucket = [];
        buckets.set(skill.group, bucket);
      }
      bucket.push({
        id: skill.id,
        title: skill.title,
        trigger: skill.trigger,
        risk: skill.risk,
        tokenCost: skill.tokenCost,
      });
    }

    const groups: SkillGroupSummary[] = [];
    for (const group of SKILL_GROUPS) {
      const skills = buckets.get(group);
      if (!skills || skills.length === 0) continue;
      groups.push({
        group,
        count: skills.length,
        skills,
      });
    }
    return groups;
  }

  route(intent: string, opts?: SkillRouteOptions): SkillRouteResult {
    const intentLower = typeof intent === "string" ? intent.trim().toLowerCase() : "";
    if (!intentLower) {
      return { matched: [], skippedAlreadyLoaded: [], totalTokens: 0 };
    }

    if (opts?.group !== undefined && !isSkillGroup(opts.group)) {
      throw new SkillVaultError(
        "invalid_skill_group",
        `Skill group must be one of: ${SKILL_GROUPS.join(", ")}.`,
      );
    }

    const rawMax = opts?.maxResults ?? 2;
    const maxResults = Math.min(3, Math.max(1, Math.floor(Number.isFinite(rawMax) ? rawMax : 2)));

    const rawBudget = opts?.tokenBudget ?? 2000;
    const tokenBudget =
      typeof rawBudget === "number" && Number.isFinite(rawBudget) && rawBudget >= 0
        ? Math.floor(rawBudget)
        : 2000;

    const intentTokens = new Set(tokenize(intentLower));
    const scored: Array<{ skill: SkillEntry; score: number }> = [];

    for (const skill of this.skills.values()) {
      if (opts?.group !== undefined && skill.group !== opts.group) continue;
      const score = scoreSkill(intentLower, intentTokens, skill);
      if (score > 0) {
        scored.push({ skill, score });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.skill.tokenCost !== b.skill.tokenCost) return a.skill.tokenCost - b.skill.tokenCost;
      return a.skill.id.localeCompare(b.skill.id);
    });

    const sessionId =
      typeof opts?.sessionId === "string" && opts.sessionId.trim()
        ? opts.sessionId.trim()
        : undefined;

    let loadedSet = sessionId ? this.sessionLoaded.get(sessionId) : undefined;
    const matched: SkillEntry[] = [];
    const skippedAlreadyLoaded: string[] = [];
    let totalTokens = 0;

    for (const { skill } of scored) {
      if (loadedSet?.has(skill.id)) {
        skippedAlreadyLoaded.push(skill.id);
        continue;
      }

      if (matched.length >= maxResults) {
        break;
      }

      if (totalTokens + skill.tokenCost > tokenBudget) {
        continue;
      }

      matched.push(cloneEntry(skill));
      totalTokens += skill.tokenCost;

      if (sessionId) {
        if (!loadedSet) {
          loadedSet = new Set<string>();
          this.sessionLoaded.set(sessionId, loadedSet);
        }
        loadedSet.add(skill.id);
      }
    }

    return {
      matched,
      skippedAlreadyLoaded,
      totalTokens,
    };
  }

  resetSession(sessionId: string): boolean {
    return this.sessionLoaded.delete(sessionId);
  }
}
