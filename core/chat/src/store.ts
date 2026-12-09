import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatPersistedState } from "./types.ts";

export interface ChatStoreOptions {
  filePath?: string;
  clock?: () => Date;
}

export function emptyChatState(): ChatPersistedState {
  return {
    version: 1,
    sessions: [],
    approvals: [],
    approvalRules: [],
    lockedTools: [],
  };
}

export class ChatStore {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private state: ChatPersistedState = emptyChatState();
  private loaded = false;
  private mutex: Promise<void> = Promise.resolve();
  private recoveryEntries: Array<{ kind: string; path: string }> = [];

  constructor(options: ChatStoreOptions = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const prior = this.mutex;
    let release!: () => void;
    this.mutex = new Promise<void>((r) => {
      release = r;
    });
    await prior;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  getRecoveryEntries() {
    return [...this.recoveryEntries];
  }

  /**
   * Loads persisted state and applies A-011 restart recovery:
   * any assistant turn left in "streaming" status across a server restart
   * is explicitly marked "lost" (never duplicated, never stuck active).
   */
  async load(): Promise<ChatPersistedState> {
    if (this.loaded) return this.state;
    if (!this.filePath) {
      this.loaded = true;
      return this.state;
    }

    let raw = "";
    let exists = true;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        exists = false;
      } else {
        throw err;
      }
    }

    let needsPersist = false;
    if (exists) {
      try {
        const parsed = JSON.parse(raw) as Partial<ChatPersistedState>;
        this.state = {
          version: typeof parsed.version === "number" ? parsed.version : 1,
          sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
          approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
          approvalRules: Array.isArray(parsed.approvalRules) ? parsed.approvalRules : [],
          lockedTools: Array.isArray(parsed.lockedTools) ? parsed.lockedTools : [],
        };
      } catch {
        const stamp = this.clock().toISOString().replaceAll(":", "-");
        let backup = `${this.filePath}.corrupt-${stamp}`;
        let suffix = 0;
        while (true) {
          try {
            await stat(backup);
            backup = `${this.filePath}.corrupt-${stamp}.${++suffix}`;
          } catch (e: unknown) {
            if ((e as NodeJS.ErrnoException)?.code === "ENOENT") break;
            throw e;
          }
        }
        await rename(this.filePath, backup);
        this.recoveryEntries.push({ kind: "invalid_json", path: backup });
        this.state = emptyChatState();
      }
    }

    const now = this.clock().toISOString();
    for (const session of this.state.sessions) {
      if (session.activeTurnId) {
        session.activeTurnId = null;
        needsPersist = true;
      }
      for (const msg of session.messages) {
        if (msg.status === "streaming") {
          msg.status = "lost";
          msg.updatedAt = now;
          msg.error = {
            code: "turn_lost_on_restart",
            cause: "The server restarted before this answer finished.",
            fix: "Retry or regenerate this message to continue.",
            action: "retry",
            retryable: true,
          };
          needsPersist = true;
        }
      }
    }

    this.loaded = true;
    if (needsPersist) {
      await this.save();
    }
    return this.state;
  }

  getState(): ChatPersistedState {
    return this.state;
  }

  async save(): Promise<void> {
    if (!this.filePath) return;
    await this.withLock(async () => {
      await mkdir(dirname(this.filePath!), { recursive: true });
      const tmp = `${this.filePath!}.tmp-${randomUUID()}`;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(tmp, "wx", 0o600);
        await handle.writeFile(JSON.stringify(this.state, null, 2));
        await handle.sync();
        await handle.close();
        handle = undefined;
        await rename(tmp, this.filePath!);
      } catch (err) {
        try {
          await handle?.close();
        } catch {}
        try {
          await rm(tmp, { force: true });
        } catch {}
        throw err;
      }
    });
  }
}
