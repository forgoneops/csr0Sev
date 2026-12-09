import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export type TerminalPlacement = "pane" | "side_dock" | "tab";
export type TerminalSplitCount = 1 | 2 | 3 | 4;
export type TerminalCallerRole = "owner" | "agent";

export interface TerminalSession {
  id: string;
  title: string;
  cwd: string;
  lines: string[];
  totalBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface SavedTerminalLayout {
  name: string;
  placement: TerminalPlacement;
  split: TerminalSplitCount;
  ratios: number[];
  paneSessionIds: string[];
}

export interface TerminalState {
  version: 1;
  placement: TerminalPlacement;
  hidden: boolean;
  split: TerminalSplitCount;
  ratios: number[];
  paneSessionIds: string[];
  activePaneIndex: number;
  maxLines: number;
  maxBytes: number;
  sessions: TerminalSession[];
  savedLayouts: SavedTerminalLayout[];
}

export class TerminalAccessError extends Error {
  constructor(readonly code: "terminal_owner_only" | "invalid_placement" | "invalid_split", message: string) {
    super(message);
    this.name = "TerminalAccessError";
  }
}

const VALID_PLACEMENTS = new Set<TerminalPlacement>(["pane", "side_dock", "tab"]);
const DEFAULT_MAX_LINES = 2000;
const DEFAULT_MAX_BYTES = 512 * 1024;

function defaultRatios(split: TerminalSplitCount): number[] {
  return Array.from({ length: split }, () => Number((100 / split).toFixed(2)));
}

function normalizeRatios(split: TerminalSplitCount, ratios?: number[]): number[] {
  if (!ratios || ratios.length !== split || ratios.some((r) => !Number.isFinite(r) || r <= 0)) {
    return defaultRatios(split);
  }
  const sum = ratios.reduce((a, b) => a + b, 0);
  if (sum <= 0) return defaultRatios(split);
  return ratios.map((r) => Number(((r / sum) * 100).toFixed(2)));
}

export interface TerminalManagerOptions {
  filePath?: string;
  maxLines?: number;
  maxBytes?: number;
  clock?: () => Date;
}

/**
 * A-089, A-207, A-276:
 * - 3 placements: "pane", "side_dock", "tab"; state survives hide & placement switch.
 * - Up to 4-way split (1..4) with resizable ratios, saved layouts, and one clear exitSplit().
 * - Bounded scrollback memory (maxLines & maxBytes) so long idle/output never leaks memory.
 * - No PIN, strictly owner-only (never open to agents: throws TerminalAccessError).
 */
export class TerminalManager {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private state: TerminalState;
  private loaded = false;

  constructor(options: TerminalManagerOptions = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
    const initialId = "term-main";
    const now = this.clock().toISOString();
    this.state = {
      version: 1,
      placement: "pane",
      hidden: false,
      split: 1,
      ratios: [100],
      paneSessionIds: [initialId],
      activePaneIndex: 0,
      maxLines: options.maxLines ?? DEFAULT_MAX_LINES,
      maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
      sessions: [{ id: initialId, title: "Shell 1", cwd: "~", lines: [], totalBytes: 0, createdAt: now, updatedAt: now }],
      savedLayouts: [],
    };
  }

  private assertOwner(role: TerminalCallerRole): void {
    if (role !== "owner") {
      throw new TerminalAccessError("terminal_owner_only", "Terminal is owner-only and never open to agents.");
    }
  }

  async load(): Promise<TerminalState> {
    if (this.loaded) return structuredClone(this.state);
    if (this.filePath) {
      try {
        const raw = await readFile(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<TerminalState>;
        if (parsed && parsed.version === 1 && Array.isArray(parsed.sessions) && parsed.sessions.length > 0) {
          const split = ([1, 2, 3, 4].includes(parsed.split as number) ? parsed.split : 1) as TerminalSplitCount;
          const placement = VALID_PLACEMENTS.has(parsed.placement as TerminalPlacement)
            ? (parsed.placement as TerminalPlacement)
            : "pane";
          this.state = {
            version: 1,
            placement,
            hidden: Boolean(parsed.hidden),
            split,
            ratios: normalizeRatios(split, parsed.ratios),
            paneSessionIds: Array.isArray(parsed.paneSessionIds) && parsed.paneSessionIds.length === split
              ? parsed.paneSessionIds
              : parsed.sessions.slice(0, split).map((s) => s.id),
            activePaneIndex: typeof parsed.activePaneIndex === "number" ? Math.min(split - 1, Math.max(0, parsed.activePaneIndex)) : 0,
            maxLines: this.state.maxLines,
            maxBytes: this.state.maxBytes,
            sessions: parsed.sessions,
            savedLayouts: Array.isArray(parsed.savedLayouts) ? parsed.savedLayouts : [],
          };
        }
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

  async getState(role: TerminalCallerRole = "owner"): Promise<TerminalState> {
    this.assertOwner(role);
    await this.load();
    return structuredClone(this.state);
  }

  async createSession(role: TerminalCallerRole, input: { title?: string; cwd?: string } = {}): Promise<TerminalSession> {
    this.assertOwner(role);
    await this.load();
    const now = this.clock().toISOString();
    const session: TerminalSession = {
      id: randomUUID(),
      title: input.title?.trim() || `Shell ${this.state.sessions.length + 1}`,
      cwd: input.cwd?.trim() || "~",
      lines: [],
      totalBytes: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.state.sessions.push(session);
    await this.save();
    return structuredClone(session);
  }

  /** Appends output/input lines while strictly enforcing bounded scrollback memory (A-089). */
  async appendOutput(role: TerminalCallerRole, sessionId: string, text: string): Promise<TerminalSession | null> {
    this.assertOwner(role);
    await this.load();
    const session = this.state.sessions.find((s) => s.id === sessionId);
    if (!session) return null;
    const incoming = text.split("\n");
    for (const line of incoming) {
      const bytes = Buffer.byteLength(line, "utf8");
      session.lines.push(line);
      session.totalBytes += bytes;
    }
    while (session.lines.length > this.state.maxLines || (session.totalBytes > this.state.maxBytes && session.lines.length > 1)) {
      const removed = session.lines.shift()!;
      session.totalBytes = Math.max(0, session.totalBytes - Buffer.byteLength(removed, "utf8"));
    }
    session.updatedAt = this.clock().toISOString();
    await this.save();
    return structuredClone(session);
  }

  /** A-089: switch between "pane", "side_dock", and "tab" without losing session state. */
  async setPlacement(role: TerminalCallerRole, placement: TerminalPlacement): Promise<TerminalState> {
    this.assertOwner(role);
    if (!VALID_PLACEMENTS.has(placement)) {
      throw new TerminalAccessError("invalid_placement", `Unsupported terminal placement '${String(placement)}'.`);
    }
    await this.load();
    this.state.placement = placement;
    this.state.hidden = false;
    await this.save();
    return structuredClone(this.state);
  }

  async setHidden(role: TerminalCallerRole, hidden: boolean): Promise<TerminalState> {
    this.assertOwner(role);
    await this.load();
    this.state.hidden = hidden;
    await this.save();
    return structuredClone(this.state);
  }

  /** A-207: 1..4-way split, auto-provisioning sessions for new panes as needed. */
  async setSplit(role: TerminalCallerRole, split: TerminalSplitCount): Promise<TerminalState> {
    this.assertOwner(role);
    if (![1, 2, 3, 4].includes(split)) {
      throw new TerminalAccessError("invalid_split", `Split count must be 1..4 (got ${String(split)}).`);
    }
    await this.load();
    while (this.state.sessions.length < split) {
      const now = this.clock().toISOString();
      this.state.sessions.push({
        id: randomUUID(),
        title: `Shell ${this.state.sessions.length + 1}`,
        cwd: "~",
        lines: [],
        totalBytes: 0,
        createdAt: now,
        updatedAt: now,
      });
    }
    const nextPaneIds = [...this.state.paneSessionIds];
    for (const s of this.state.sessions) {
      if (nextPaneIds.length >= split) break;
      if (!nextPaneIds.includes(s.id)) nextPaneIds.push(s.id);
    }
    this.state.split = split;
    this.state.paneSessionIds = nextPaneIds.slice(0, split);
    this.state.ratios = defaultRatios(split);
    this.state.activePaneIndex = Math.min(this.state.activePaneIndex, split - 1);
    await this.save();
    return structuredClone(this.state);
  }

  /** Resizes split panes by pointer or keyboard step (min 15% per pane). */
  async resizeSplit(role: TerminalCallerRole, paneIndex: number, deltaPercent: number): Promise<TerminalState> {
    this.assertOwner(role);
    await this.load();
    if (this.state.split <= 1 || paneIndex < 0 || paneIndex >= this.state.split - 1) {
      return structuredClone(this.state);
    }
    const next = [...this.state.ratios];
    const minPane = 15;
    const a = next[paneIndex]!;
    const b = next[paneIndex + 1]!;
    const clampedDelta = Math.max(-(a - minPane), Math.min(b - minPane, deltaPercent));
    next[paneIndex] = Number((a + clampedDelta).toFixed(2));
    next[paneIndex + 1] = Number((b - clampedDelta).toFixed(2));
    this.state.ratios = normalizeRatios(this.state.split, next);
    await this.save();
    return structuredClone(this.state);
  }

  /** One clear exit from multi-way split (Escape / Exit split button). */
  async exitSplit(role: TerminalCallerRole): Promise<TerminalState> {
    this.assertOwner(role);
    await this.load();
    const keepId = this.state.paneSessionIds[this.state.activePaneIndex] ?? this.state.sessions[0]!.id;
    this.state.split = 1;
    this.state.paneSessionIds = [keepId];
    this.state.ratios = [100];
    this.state.activePaneIndex = 0;
    await this.save();
    return structuredClone(this.state);
  }

  async saveLayout(role: TerminalCallerRole, name: string): Promise<SavedTerminalLayout> {
    this.assertOwner(role);
    await this.load();
    const trimmed = name.trim();
    if (!trimmed) throw new Error("empty_layout_name");
    const layout: SavedTerminalLayout = {
      name: trimmed,
      placement: this.state.placement,
      split: this.state.split,
      ratios: [...this.state.ratios],
      paneSessionIds: [...this.state.paneSessionIds],
    };
    this.state.savedLayouts = [
      layout,
      ...this.state.savedLayouts.filter((l) => l.name !== trimmed),
    ];
    await this.save();
    return structuredClone(layout);
  }

  async loadLayout(role: TerminalCallerRole, name: string): Promise<TerminalState | null> {
    this.assertOwner(role);
    await this.load();
    const found = this.state.savedLayouts.find((l) => l.name === name);
    if (!found) return null;
    this.state.placement = found.placement;
    this.state.split = found.split;
    this.state.ratios = normalizeRatios(found.split, found.ratios);
    this.state.paneSessionIds = [...found.paneSessionIds];
    this.state.hidden = false;
    await this.save();
    return structuredClone(this.state);
  }
}

export {
  BLOCKED_SHELL_WRAPPERS,
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  SafeCommandError,
  SafeCommandExecutor,
  type SafeCommandErrorCode,
  type SafeCommandExecutorOptions,
  type SafeCommandRequest,
  type SafeCommandResult,
} from "./pty-driver.ts";

import { SafeCommandExecutor } from "./pty-driver.ts";

export function smoke(): boolean {
  return typeof TerminalManager === "function" && typeof SafeCommandExecutor === "function";
}

export async function handle(action: string): Promise<unknown> {
  if (action === "ping") return { module: "caesar-terminal", ok: true };
  return { module: "caesar-terminal", action };
}
