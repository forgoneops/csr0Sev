import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export interface EgressTarget {
  host: string;
  trigger: string;
  enabled: boolean;
  updatedAt: string;
}

interface PersistedEgressPolicy {
  version: 1;
  targets: EgressTarget[];
}

export interface EgressPolicyStoreOptions {
  filePath: string;
  clock?: () => Date;
}

export class EgressPolicyStore {
  private readonly filePath: string;
  private readonly clock: () => Date;
  private state: PersistedEgressPolicy = { version: 1, targets: [] };
  private loaded = false;
  private mutex: Promise<void> = Promise.resolve();

  constructor(options: EgressPolicyStoreOptions) {
    if (!options.filePath.trim()) throw new TypeError("Egress policy filePath must not be empty.");
    this.filePath = resolve(options.filePath);
    this.clock = options.clock ?? (() => new Date());
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const prior = this.mutex;
    let release!: () => void;
    this.mutex = new Promise<void>((resolveLock) => (release = resolveLock));
    await prior;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async loadUnlocked(): Promise<void> {
    if (this.loaded) return;
    let missing = false;
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedEgressPolicy>;
      if (parsed.version !== 1 || !Array.isArray(parsed.targets)) {
        throw new Error("Unsupported or invalid egress policy format.");
      }
      const targets = new Map<string, EgressTarget>();
      for (const candidate of parsed.targets) {
        if (
          !candidate ||
          typeof candidate !== "object" ||
          typeof candidate.host !== "string" ||
          typeof candidate.trigger !== "string" ||
          typeof candidate.enabled !== "boolean" ||
          typeof candidate.updatedAt !== "string"
        ) {
          throw new Error("Invalid target in egress policy.");
        }
        const target = {
          host: normalizeEgressHost(candidate.host),
          trigger: normalizeEgressTrigger(candidate.trigger),
          enabled: candidate.enabled,
          updatedAt: candidate.updatedAt,
        };
        targets.set(targetKey(target.host, target.trigger), target);
      }
      this.state = { version: 1, targets: [...targets.values()] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      missing = true;
    }
    if (missing) await this.persist(this.state);
    this.loaded = true;
  }

  async load(): Promise<EgressTarget[]> {
    return this.withLock(async () => {
      await this.loadUnlocked();
      return this.sortedTargets();
    });
  }

  private sortedTargets(): EgressTarget[] {
    return structuredClone([...this.state.targets].sort((a, b) => a.host.localeCompare(b.host) || a.trigger.localeCompare(b.trigger)));
  }

  async listTargets(): Promise<EgressTarget[]> {
    return this.withLock(async () => {
      await this.loadUnlocked();
      return this.sortedTargets();
    });
  }

  /** Register a destination for the audit panel. New targets are always denied. */
  async registerTarget(hostInput: string, triggerInput: string): Promise<EgressTarget> {
    const host = normalizeEgressHost(hostInput);
    const trigger = normalizeEgressTrigger(triggerInput);
    return this.withLock(async () => {
      await this.loadUnlocked();
      const existing = this.state.targets.find((item) => item.host === host && item.trigger === trigger);
      if (existing) return structuredClone(existing);
      const created: EgressTarget = { host, trigger, enabled: false, updatedAt: this.clock().toISOString() };
      const next = { version: 1 as const, targets: [...this.state.targets, created] };
      await this.persist(next);
      this.state = next;
      return structuredClone(created);
    });
  }

  /** Explicitly switch one exact host+trigger pair on or off. */
  async setTarget(hostInput: string, triggerInput: string, enabled: boolean): Promise<EgressTarget> {
    if (typeof enabled !== "boolean") throw new TypeError("enabled must be a boolean.");
    const host = normalizeEgressHost(hostInput);
    const trigger = normalizeEgressTrigger(triggerInput);
    return this.withLock(async () => {
      await this.loadUnlocked();
      const updated: EgressTarget = { host, trigger, enabled, updatedAt: this.clock().toISOString() };
      const key = targetKey(host, trigger);
      const targets = this.state.targets.filter((item) => targetKey(item.host, item.trigger) !== key);
      const next = { version: 1 as const, targets: [...targets, updated] };
      await this.persist(next);
      this.state = next;
      return structuredClone(updated);
    });
  }

  async allows(hostInput: string, triggerInput: string): Promise<boolean> {
    const host = normalizeEgressHost(hostInput);
    const trigger = normalizeEgressTrigger(triggerInput);
    const targets = await this.listTargets();
    return targets.some((item) => item.host === host && item.trigger === trigger && item.enabled);
  }

  private async persist(next: PersistedEgressPolicy): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp-${randomUUID()}`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(temporaryPath, "wx", 0o600);
      await handle.writeFile(JSON.stringify(next, null, 2));
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      try {
        await handle?.close();
      } catch {}
      try {
        await rm(temporaryPath, { force: true });
      } catch {}
      throw error;
    }
  }
}

export function normalizeEgressHost(input: string): string {
  const raw = input.trim();
  if (!raw || raw === "*" || raw.includes("://") || /[\\/?#@\s]/.test(raw)) {
    throw new TypeError("host must be one exact hostname (with optional :port), without a scheme, path, or wildcard.");
  }
  let url: URL;
  try {
    url = new URL(`http://${raw}/`);
  } catch {
    throw new TypeError("host is not a valid hostname.");
  }
  if (url.username || url.password || url.pathname !== "/") {
    throw new TypeError("host must be one exact hostname (with optional :port), without credentials or path.");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || hostname === "*" || hostname.startsWith("*.")) throw new TypeError("host must be exact.");
  if (url.port) {
    const portNum = Number(url.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new TypeError("port must be between 1 and 65535.");
    }
    return `${hostname}:${portNum}`;
  }
  return hostname;
}

export function normalizeEgressTrigger(input: string): string {
  const trigger = input.trim();
  if (!trigger || trigger.length > 200 || /[\u0000-\u001f\u007f]/.test(trigger)) {
    throw new TypeError("trigger must be a non-empty label of at most 200 characters.");
  }
  return trigger;
}

function targetKey(host: string, trigger: string): string {
  return `${host}\u0000${trigger}`;
}

export class EgressDeniedError extends Error {
  readonly code = "egress_denied";

  constructor(
    readonly host: string,
    readonly trigger: string,
  ) {
    super(`Outbound call to '${host}' is disabled for trigger '${trigger}'.`);
    this.name = "EgressDeniedError";
  }
}

/**
 * Connector integration boundary: call this immediately before every outbound
 * operation. It records new destinations as disabled and never invokes the
 * operation unless that exact host+trigger pair has been explicitly enabled.
 */
export async function runWithEgressPolicy<T>(
  policy: EgressPolicyStore,
  destination: string | URL,
  triggerInput: string,
  operation: () => T | Promise<T>,
): Promise<T> {
  const host = destinationHost(destination);
  const trigger = normalizeEgressTrigger(triggerInput);
  const target = await policy.registerTarget(host, trigger);
  if (!target.enabled) throw new EgressDeniedError(target.host, target.trigger);
  return operation();
}

function destinationHost(destination: string | URL): string {
  if (destination instanceof URL) return normalizeEgressHost(destination.host);
  const raw = destination.trim();
  if (!raw.includes("://")) return normalizeEgressHost(raw);
  try {
    const url = new URL(raw);
    if (!url.hostname) throw new TypeError("destination URL must include a hostname.");
    return normalizeEgressHost(url.host);
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new TypeError("destination must be a hostname or absolute URL.");
  }
}
