import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ConnectorId, RouteRecord, RoutingCategory, RoutingPolicy } from "./types.ts";

export function defaultRoutingPolicy(): RoutingPolicy {
  return {
    version: 1,
    defaultCategory: "default",
    categories: {
      default: {
        id: "default",
        label: "Default (Caesar primary)",
        chain: [
          { connectorId: "hermes", modelId: "hermes-caesar" },
          { connectorId: "claude", modelId: "claude-sonnet-4" },
          { connectorId: "codex", modelId: "gpt-5-codex" },
          { connectorId: "agy", modelId: "agy-default" },
        ],
      },
      coding: {
        id: "coding",
        label: "Coding",
        chain: [
          { connectorId: "claude", modelId: "claude-sonnet-4" },
          { connectorId: "codex", modelId: "gpt-5-codex" },
          { connectorId: "agy", modelId: "agy-default" },
          { connectorId: "hermes", modelId: "hermes-caesar" },
        ],
      },
      fast: {
        id: "fast",
        label: "Fast",
        chain: [
          { connectorId: "hermes", modelId: "hermes-fast" },
          { connectorId: "claude", modelId: "claude-haiku-4" },
          { connectorId: "codex", modelId: "gpt-5-codex-mini" },
        ],
      },
    },
  };
}

export interface RoutingStoreOptions {
  filePath?: string;
  clock?: () => Date;
}

export class RoutingStore {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private policy: RoutingPolicy;
  private loaded = false;
  private mutex: Promise<void> = Promise.resolve();

  constructor(options: RoutingStoreOptions = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.clock = options.clock ?? (() => new Date());
    this.policy = defaultRoutingPolicy();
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

  async load(): Promise<RoutingPolicy> {
    if (!this.filePath) {
      this.loaded = true;
      return structuredClone(this.policy);
    }
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<RoutingPolicy>;
      if (parsed && typeof parsed === "object" && parsed.categories && typeof parsed.categories === "object") {
        this.policy = {
          version: typeof parsed.version === "number" ? parsed.version : 1,
          defaultCategory: typeof parsed.defaultCategory === "string" ? parsed.defaultCategory : "default",
          categories: parsed.categories,
        };
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT" && !(err instanceof SyntaxError)) {
        throw err;
      }
      if (err instanceof SyntaxError) {
        this.policy = defaultRoutingPolicy();
      }
    }
    this.loaded = true;
    return structuredClone(this.policy);
  }

  async getPolicy(): Promise<RoutingPolicy> {
    if (!this.loaded) {
      await this.load();
    }
    return structuredClone(this.policy);
  }

  /**
   * Transactional category update (A-034): writes only to our own store with
   * atomic tmp->sync->rename (0600) and in-process mutex so concurrent updates
   * never clobber each other or touch host config files.
   */
  async upsertCategory(category: RoutingCategory): Promise<RoutingPolicy> {
    return this.withLock(async () => {
      if (!this.loaded) await this.load();
      const next: RoutingPolicy = {
        ...this.policy,
        version: this.policy.version + 1,
        categories: {
          ...this.policy.categories,
          [category.id]: structuredClone(category),
        },
      };
      await this.persist(next);
      this.policy = next;
      return structuredClone(this.policy);
    });
  }

  async replacePolicy(policy: RoutingPolicy): Promise<RoutingPolicy> {
    return this.withLock(async () => {
      if (!this.loaded) await this.load();
      const next: RoutingPolicy = {
        version: this.policy.version + 1,
        defaultCategory: policy.defaultCategory || "default",
        categories: structuredClone(policy.categories),
      };
      await this.persist(next);
      this.policy = next;
      return structuredClone(this.policy);
    });
  }

  private async persist(next: RoutingPolicy): Promise<void> {
    if (!this.filePath) return;
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${randomUUID()}`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tmp, "wx", 0o600);
      await handle.writeFile(JSON.stringify(next, null, 2));
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tmp, this.filePath);
    } catch (err) {
      try {
        await handle?.close();
      } catch {}
      try {
        await rm(tmp, { force: true });
      } catch {}
      throw err;
    }
  }

  /**
   * Prepare a route record (A-032, A-033).
   * Always returns status="prepared" — never claims the turn ran.
   */
  async prepareRoute(opts: {
    category?: string;
    preferredConnectorId?: ConnectorId;
    preferredModelId?: string;
    availableConnectors?: ReadonlySet<ConnectorId>;
    disabledConnectors?: ReadonlySet<ConnectorId>;
    primaryConnectorId?: ConnectorId | null;
    primaryModelId?: string;
    skipUseless?: ReadonlySet<ConnectorId>;
  }): Promise<RouteRecord> {
    const policy = await this.getPolicy();
    const catId = opts.category ?? policy.defaultCategory;
    const now = this.clock().toISOString();

    const isEligible = (id: ConnectorId): boolean =>
      (!opts.disabledConnectors || !opts.disabledConnectors.has(id)) &&
      (!opts.availableConnectors || opts.availableConnectors.has(id)) &&
      (!opts.skipUseless || !opts.skipUseless.has(id));

    const preferredEligible =
      Boolean(opts.preferredConnectorId && opts.preferredModelId) &&
      isEligible(opts.preferredConnectorId!);

    if (preferredEligible && opts.preferredConnectorId && opts.preferredModelId) {
      return {
        id: randomUUID(),
        category: catId,
        connectorId: opts.preferredConnectorId,
        modelId: opts.preferredModelId,
        reason: `Explicit conversation selection (${opts.preferredConnectorId}/${opts.preferredModelId})`,
        fallbackIndex: 0,
        status: "prepared",
        preparedAt: now,
      };
    }

    const cat = policy.categories[catId] ?? policy.categories[policy.defaultCategory];
    const chain = cat?.chain ?? [];

    // On the default category, honor the configured primaryConnectorId first when eligible.
    if (catId === policy.defaultCategory && opts.primaryConnectorId && isEligible(opts.primaryConnectorId)) {
      const fromChain = chain.find((c) => c.connectorId === opts.primaryConnectorId);
      const modelId = opts.primaryModelId ?? fromChain?.modelId ?? `${opts.primaryConnectorId}-default`;
      return {
        id: randomUUID(),
        category: catId,
        connectorId: opts.primaryConnectorId,
        modelId,
        reason: `Primary connector route (${opts.primaryConnectorId}/${modelId})`,
        fallbackIndex: 0,
        status: "prepared",
        preparedAt: now,
      };
    }

    for (let i = 0; i < chain.length; i++) {
      const target = chain[i]!;
      if (!isEligible(target.connectorId)) continue;
      return {
        id: randomUUID(),
        category: catId,
        connectorId: target.connectorId,
        modelId: target.modelId,
        reason:
          i === 0
            ? `Category '${catId}' primary route (${target.connectorId}/${target.modelId})`
            : `Category '${catId}' fallback #${i + 1} (${target.connectorId}/${target.modelId})`,
        fallbackIndex: i,
        status: "prepared",
        preparedAt: now,
      };
    }

    // Fallback when no healthy chain entry is eligible: prefer an enabled/available connector,
    // never falling back to a disabled connector or hardcoded "hermes".
    const isNotDisabled = (id: ConnectorId): boolean =>
      (!opts.disabledConnectors || !opts.disabledConnectors.has(id)) &&
      (!opts.availableConnectors || opts.availableConnectors.has(id));

    const primaryFallback =
      opts.primaryConnectorId && isNotDisabled(opts.primaryConnectorId)
        ? { connectorId: opts.primaryConnectorId, modelId: opts.primaryModelId ?? `${opts.primaryConnectorId}-default` }
        : null;
    const enabledChainFallback = chain.find((target) => isNotDisabled(target.connectorId));
    const firstAvailableId = opts.availableConnectors
      ? [...opts.availableConnectors].find((id) => isNotDisabled(id))
      : undefined;
    const preferredNotDisabled =
      opts.preferredConnectorId && isNotDisabled(opts.preferredConnectorId)
        ? { connectorId: opts.preferredConnectorId, modelId: opts.preferredModelId ?? `${opts.preferredConnectorId}-default` }
        : null;

    const fallback =
      preferredNotDisabled ??
      primaryFallback ??
      enabledChainFallback ??
      (firstAvailableId ? { connectorId: firstAvailableId, modelId: `${firstAvailableId}-default` } : null);

    if (!fallback) {
      throw new Error("no_enabled_connector");
    }

    return {
      id: randomUUID(),
      category: catId,
      connectorId: fallback.connectorId,
      modelId: fallback.modelId,
      reason: `Fallback to ${fallback.connectorId} (no healthy route in '${catId}')`,
      fallbackIndex: 0,
      status: "prepared",
      preparedAt: now,
    };
  }

  async resolveRoute(
    opts: Parameters<RoutingStore["prepareRoute"]>[0],
  ): Promise<RouteRecord> {
    return this.prepareRoute(opts);
  }

  markRouteCompleted(record: RouteRecord): RouteRecord {
    return {
      ...record,
      status: "completed",
      finishedAt: this.clock().toISOString(),
    };
  }

  markRouteFailed(record: RouteRecord, errorCode: string): RouteRecord {
    return {
      ...record,
      status: "failed",
      finishedAt: this.clock().toISOString(),
      errorCode,
    };
  }
}
