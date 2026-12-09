import { randomUUID } from "node:crypto";
import type { ConnectorId } from "../../connectors/src/types.ts";
import type {
  ApprovalDecisionAction,
  ApprovalItem,
  ApprovalRule,
  ApprovalScope,
} from "./types.ts";
import type { ChatStore } from "./store.ts";

export type CallerRole = "owner" | "agent";

const INDIRECT_WRAPPER_TOOLS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "eval",
  "exec",
  "run_shell",
  "shell",
  "cmd",
  "powershell",
  "pwsh",
]);

/**
 * Canonicalizes a tool identifier structurally (A-041):
 * strips separators, whitespace, quotes, path prefixes, and lowercases.
 */
export function canonicalizeToolName(raw: string): string {
  const trimmed = raw.trim().replace(/^["'`]+|["'`]+$/g, "");
  const base = trimmed.includes("/") ? trimmed.slice(trimmed.lastIndexOf("/") + 1) : trimmed;
  return base.toLowerCase().replace(/[\s\-_.'"`\\]+/g, "");
}

function decodePossibleEncodings(input: string): string[] {
  const variants = [input];
  // URL-encoded
  try {
    const decoded = decodeURIComponent(input);
    if (decoded !== input) variants.push(decoded);
  } catch {}
  // Hex escape \xNN
  if (/\\x[0-9a-fA-F]{2}/.test(input)) {
    variants.push(
      input.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    );
  }
  // Base64 tokens of length >= 4
  const b64Matches = input.match(/[A-Za-z0-9+/]{4,}={0,2}/g) ?? [];
  for (const token of b64Matches) {
    if (token.length % 4 !== 0) continue;
    try {
      const decoded = Buffer.from(token, "base64").toString("utf8");
      if (/^[\x20-\x7e\s]+$/.test(decoded) && decoded.trim().length > 0) {
        variants.push(decoded);
      }
    } catch {}
  }
  return variants;
}

function collectPayloadStrings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || value === null || value === undefined) return out;
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectPayloadStrings(item, out, depth + 1);
  } else if (typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectPayloadStrings(v, out, depth + 1);
    }
  }
  return out;
}

/**
 * Structural tool guard (A-041):
 * Checks whether a tool invocation is locked, refusing:
 * - direct matches regardless of case, spacing, or split tokens
 * - encoded forms (URL, hex, base64)
 * - indirect invocations routed through shell/eval wrappers
 */
export function evaluateToolGuard(
  toolName: string,
  args: Record<string, unknown>,
  lockedTools: readonly string[],
): { allowed: true } | { allowed: false; lockedTool: string; reason: string } {
  if (lockedTools.length === 0) return { allowed: true };

  const lockedCanonical = lockedTools.map((t) => ({ raw: t, canon: canonicalizeToolName(t) })).filter((x) => x.canon.length > 0);
  const directCanon = canonicalizeToolName(toolName);

  for (const locked of lockedCanonical) {
    if (directCanon === locked.canon) {
      return {
        allowed: false,
        lockedTool: locked.raw,
        reason: `Tool '${locked.raw}' is locked by policy.`,
      };
    }
  }

  // Check indirect invocation through shell/eval wrappers or encoded/split args
  const isWrapper = INDIRECT_WRAPPER_TOOLS.has(directCanon) || directCanon.includes("shell") || directCanon.includes("exec");
  const argStrings = collectPayloadStrings(args);
  const joinedArgs = argStrings.join("");

  for (const rawStr of [...argStrings, joinedArgs]) {
    for (const variant of decodePossibleEncodings(rawStr)) {
      const variantCanon = canonicalizeToolName(variant);
      for (const locked of lockedCanonical) {
        if (isWrapper && variantCanon.includes(locked.canon)) {
          return {
            allowed: false,
            lockedTool: locked.raw,
            reason: `Indirect invocation of locked tool '${locked.raw}' via '${toolName}' is refused.`,
          };
        }
        if (variantCanon === locked.canon) {
          return {
            allowed: false,
            lockedTool: locked.raw,
            reason: `Encoded or split invocation of locked tool '${locked.raw}' is refused.`,
          };
        }
      }
    }
  }

  return { allowed: true };
}

export interface ApprovalInboxOptions {
  store: ChatStore;
  clock?: () => Date;
  onDecision?: (item: ApprovalItem) => void;
}

export class ApprovalInbox {
  private readonly store: ChatStore;
  private readonly clock: () => Date;
  private readonly onDecision?: (item: ApprovalItem) => void;
  private readonly waiters = new Map<string, Array<(item: ApprovalItem) => void>>();

  constructor(options: ApprovalInboxOptions) {
    this.store = options.store;
    this.clock = options.clock ?? (() => new Date());
    this.onDecision = options.onDecision;
  }

  listApprovals(status?: ApprovalItem["status"]): ApprovalItem[] {
    const all = this.store.getState().approvals;
    return status ? all.filter((a) => a.status === status) : [...all];
  }

  listRules(): ApprovalRule[] {
    return [...this.store.getState().approvalRules];
  }

  listLockedTools(): string[] {
    return [...this.store.getState().lockedTools];
  }

  async setLockedTools(tools: string[]): Promise<string[]> {
    const unique = [...new Set(tools.map((t) => t.trim()).filter(Boolean))];
    this.store.getState().lockedTools = unique;
    await this.store.save();
    return [...unique];
  }

  hasAlwaysAllowRule(connectorId: ConnectorId, toolName: string): boolean {
    const canon = canonicalizeToolName(toolName);
    return this.store
      .getState()
      .approvalRules.some((r) => r.connectorId === connectorId && canonicalizeToolName(r.toolName) === canon && r.effect === "allow");
  }

  /**
   * Submit an approval request (A-040). Both agents and owners can submit,
   * but locked tools (A-041) are refused structurally before queuing.
   */
  async submit(input: {
    sessionId: string;
    turnId: string;
    connectorId: ConnectorId;
    toolName: string;
    actionSummary: string;
    payload: Record<string, unknown>;
  }): Promise<
    | { ok: true; item: ApprovalItem; autoApproved: boolean }
    | { ok: false; code: "tool_locked"; reason: string }
  > {
    const guard = evaluateToolGuard(input.toolName, input.payload, this.store.getState().lockedTools);
    if (!guard.allowed) {
      return { ok: false, code: "tool_locked", reason: guard.reason };
    }

    const now = this.clock().toISOString();
    const auto = this.hasAlwaysAllowRule(input.connectorId, input.toolName);
    const item: ApprovalItem = {
      id: randomUUID(),
      sessionId: input.sessionId,
      turnId: input.turnId,
      connectorId: input.connectorId,
      toolName: input.toolName,
      actionSummary: input.actionSummary,
      payload: structuredClone(input.payload),
      status: auto ? "approved" : "pending",
      ...(auto ? { decisionScope: "always", decidedAt: now, decidedBy: "owner" as const } : {}),
      createdAt: now,
    };

    this.store.getState().approvals.unshift(item);
    await this.store.save();
    return { ok: true, item, autoApproved: auto };
  }

  /**
   * Decide an approval item (A-040):
   * - An agent caller token can NEVER decide (403 agent_cannot_decide).
   * - Only the human owner can approve, edit, send_back, or reject.
   * - scope="always" adds a visible ApprovalRule.
   */
  async decide(input: {
    id: string;
    callerRole: CallerRole;
    action: ApprovalDecisionAction;
    scope?: ApprovalScope;
    editedPayload?: Record<string, unknown>;
    note?: string;
  }): Promise<
    | { ok: true; item: ApprovalItem; rule?: ApprovalRule }
    | { ok: false; status: number; code: string; reason: string }
  > {
    if (input.callerRole !== "owner") {
      return {
        ok: false,
        status: 403,
        code: "agent_cannot_decide",
        reason: "An agent token can submit approval requests and never decide them.",
      };
    }

    const item = this.store.getState().approvals.find((a) => a.id === input.id);
    if (!item) {
      return { ok: false, status: 404, code: "not_found", reason: "Approval item not found." };
    }
    if (item.status !== "pending") {
      return { ok: false, status: 409, code: "already_decided", reason: `Approval is already ${item.status}.` };
    }

    const now = this.clock().toISOString();
    const statusMap: Record<ApprovalDecisionAction, ApprovalItem["status"]> = {
      approve: "approved",
      edit: "edited",
      send_back: "sent_back",
      reject: "rejected",
    };

    item.status = statusMap[input.action];
    item.decisionScope = input.scope ?? "once";
    item.decidedAt = now;
    item.decidedBy = "owner";
    if (input.editedPayload) item.editedPayload = structuredClone(input.editedPayload);
    if (input.note) item.note = input.note;

    let createdRule: ApprovalRule | undefined;
    if ((input.action === "approve" || input.action === "edit") && input.scope === "always") {
      if (!this.hasAlwaysAllowRule(item.connectorId, item.toolName)) {
        createdRule = {
          id: randomUUID(),
          connectorId: item.connectorId,
          toolName: item.toolName,
          effect: "allow",
          createdAt: now,
        };
        this.store.getState().approvalRules.push(createdRule);
      }
    }

    await this.store.save();
    this.onDecision?.(item);

    const pendingWaiters = this.waiters.get(item.id);
    if (pendingWaiters) {
      this.waiters.delete(item.id);
      for (const resolveWaiter of pendingWaiters) resolveWaiter(item);
    }

    return { ok: true, item, ...(createdRule ? { rule: createdRule } : {}) };
  }

  async revokeRule(ruleId: string, callerRole: CallerRole): Promise<{ ok: true } | { ok: false; status: number; code: string }> {
    if (callerRole !== "owner") {
      return { ok: false, status: 403, code: "agent_cannot_decide" };
    }
    const rules = this.store.getState().approvalRules;
    const idx = rules.findIndex((r) => r.id === ruleId);
    if (idx === -1) return { ok: false, status: 404, code: "not_found" };
    rules.splice(idx, 1);
    await this.store.save();
    return { ok: true };
  }

  waitForDecision(approvalId: string, signal?: AbortSignal): Promise<ApprovalItem | null> {
    const existing = this.store.getState().approvals.find((a) => a.id === approvalId);
    if (existing && existing.status !== "pending") {
      return Promise.resolve(existing);
    }
    return new Promise((resolvePromise) => {
      const list = this.waiters.get(approvalId) ?? [];
      const onDecide = (item: ApprovalItem) => {
        signal?.removeEventListener("abort", onAbort);
        resolvePromise(item);
      };
      const onAbort = () => {
        const current = this.waiters.get(approvalId);
        if (current) {
          const next = current.filter((fn) => fn !== onDecide);
          if (next.length === 0) this.waiters.delete(approvalId);
          else this.waiters.set(approvalId, next);
        }
        resolvePromise(null);
      };
      if (signal?.aborted) {
        resolvePromise(null);
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      list.push(onDecide);
      this.waiters.set(approvalId, list);
    });
  }
}
