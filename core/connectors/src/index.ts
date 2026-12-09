import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  EgressDeniedError,
  runWithEgressPolicy,
  type EgressPolicyStore,
} from "../../egress/src/index.ts";
import {
  createAgyAdapter,
  createClaudeAdapter,
  createCodexAdapter,
  createCustomConnectorAdapter,
  createHermesAdapter,
  validateAttachmentsForAdapter,
  type CliRunner,
} from "./adapters.ts";
import { RoutingStore, type RoutingStoreOptions } from "./routing.ts";
import type {
  ConnectorAdapter,
  ConnectorCapabilities,
  ConnectorEgressTarget,
  ConnectorHealth,
  ConnectorId,
  ConnectorModel,
  ConnectorRegistryConfig,
  CrewMemberInfo,
  CustomConnectorConfig,
  CustomConnectorKind,
  RouteRecord,
} from "./types.ts";

export * from "./types.ts";
export * from "./adapters.ts";
export * from "./routing.ts";
export * from "./mcp-servers.ts";

export interface ConnectorSnapshot {
  id: ConnectorId;
  label: string;
  protocol: ConnectorAdapter["protocol"];
  scope: ConnectorAdapter["scope"];
  capabilities: ConnectorCapabilities;
  crew: CrewMemberInfo;
  egress?: ConnectorEgressTarget;
  health: ConnectorHealth;
  models: ConnectorModel[];
  enabled: boolean;
  custom: boolean;
  primary: boolean;
}

export interface ConnectorRegistryOptions {
  adapters?: ConnectorAdapter[];
  routing?: RoutingStoreOptions;
  egressPolicy?: EgressPolicyStore;
  configFile?: string;
  primaryConnectorId?: ConnectorId | null;
  fetch?: typeof globalThis.fetch;
  runner?: CliRunner;
  env?: NodeJS.ProcessEnv;
  clock?: () => Date;
}

export const BUILT_IN_CONNECTOR_IDS: ReadonlySet<string> = new Set(["hermes", "claude", "codex", "agy"]);
const VALID_CUSTOM_KINDS = new Set<CustomConnectorKind>(["openai-http", "generic-cli", "webhook"]);
const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const FORBIDDEN_SHELL_BINARIES = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "fish",
  "cmd",
  "cmd.exe",
  "powershell",
  "pwsh",
]);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEX_ACCENT_RE = /^#[0-9a-f]{3,8}$/i;

export function validateCustomConnectorConfig(
  raw: unknown,
): { ok: true; config: CustomConnectorConfig } | { ok: false; code: string; cause: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "invalid_config", cause: "Connector config must be an object." };
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!id || !CONNECTOR_ID_RE.test(id)) {
    return { ok: false, code: "invalid_id", cause: "Connector id must be 1-64 alphanumeric, dot, dash, or underscore characters." };
  }
  const label = typeof obj.label === "string" ? obj.label.trim() : "";
  if (!label) {
    return { ok: false, code: "invalid_label", cause: "Connector label is required." };
  }
  const kind = obj.kind as CustomConnectorKind;
  if (!VALID_CUSTOM_KINDS.has(kind)) {
    return { ok: false, code: "invalid_kind", cause: "Connector kind must be 'openai-http', 'generic-cli', or 'webhook'." };
  }
  const scope = obj.scope === "cloud" ? "cloud" : obj.scope === "local" ? "local" : null;
  if (!scope) {
    return { ok: false, code: "invalid_scope", cause: "Connector scope must be 'local' or 'cloud'." };
  }
  const endpoint = typeof obj.endpoint === "string" ? obj.endpoint.trim() : undefined;
  const binary = typeof obj.binary === "string" ? obj.binary.trim() : undefined;
  if ((kind === "openai-http" || kind === "webhook") && !endpoint) {
    return { ok: false, code: "missing_endpoint", cause: `Connector kind '${kind}' requires an HTTP endpoint URL.` };
  }
  if (endpoint) {
    try {
      const u = new URL(endpoint);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return { ok: false, code: "invalid_endpoint", cause: "Endpoint URL must use http:// or https://." };
      }
      if (u.username || u.password) {
        return { ok: false, code: "invalid_endpoint", cause: "Endpoint URL must not include embedded credentials." };
      }
      if (kind === "openai-http" && (u.search || u.hash)) {
        return { ok: false, code: "invalid_endpoint", cause: "OpenAI-compatible endpoint URL must not include query parameters or fragments." };
      }
    } catch {
      return { ok: false, code: "invalid_endpoint", cause: "Endpoint must be a valid URL." };
    }
  }
  if (kind === "generic-cli" && !binary) {
    return { ok: false, code: "missing_binary", cause: "Connector kind 'generic-cli' requires a CLI binary." };
  }
  if (binary) {
    if (/\s/.test(binary) || CONTROL_CHAR_RE.test(binary)) {
      return { ok: false, code: "invalid_binary", cause: "CLI binary must not contain whitespace or control characters." };
    }
    const base = binary.split(/[\\/]/).pop()?.toLowerCase() ?? "";
    if (!base || FORBIDDEN_SHELL_BINARIES.has(base)) {
      return { ok: false, code: "invalid_binary", cause: `Shell interpreter '${base || binary}' is not allowed as a connector binary.` };
    }
  }
  const apiKeyEnv = typeof obj.apiKeyEnv === "string" && obj.apiKeyEnv.trim() ? obj.apiKeyEnv.trim() : undefined;
  if (apiKeyEnv && !ENV_VAR_NAME_RE.test(apiKeyEnv)) {
    return {
      ok: false,
      code: "invalid_api_key_env",
      cause: "apiKeyEnv must be an environment variable name (e.g. XAI_API_KEY), never a raw secret.",
    };
  }
  let args: string[] | undefined;
  if (obj.args !== undefined) {
    if (!Array.isArray(obj.args) || !obj.args.every((a) => typeof a === "string")) {
      return { ok: false, code: "invalid_args", cause: "CLI args must be an array of strings." };
    }
    if (obj.args.some((a) => CONTROL_CHAR_RE.test(a))) {
      return { ok: false, code: "invalid_args", cause: "CLI args must not contain NUL or control characters." };
    }
    args = [...obj.args];
  }
  const rawModels = Array.isArray(obj.models) ? obj.models : [];
  const models: ConnectorModel[] = rawModels
    .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null && !Array.isArray(m))
    .map((m) => ({
      id: typeof m.id === "string" && m.id.trim() ? m.id.trim() : `${id}-default`,
      label: typeof m.label === "string" && m.label.trim() ? m.label.trim() : String(m.id ?? label),
      provider: typeof m.provider === "string" && m.provider.trim() ? m.provider.trim() : label,
      local: typeof m.local === "boolean" ? m.local : scope === "local",
      efforts: Array.isArray(m.efforts) && m.efforts.length > 0
        ? (m.efforts.filter((e) => e === "low" || e === "medium" || e === "high") as ConnectorModel["efforts"])
        : ["low", "medium", "high"],
    }));

  const crew = obj.crew && typeof obj.crew === "object" && !Array.isArray(obj.crew)
    ? (obj.crew as Partial<CrewMemberInfo>)
    : undefined;
  if (crew && crew.accent !== undefined) {
    if (typeof crew.accent !== "string" || !HEX_ACCENT_RE.test(crew.accent)) {
      return { ok: false, code: "invalid_accent", cause: "crew.accent must be a valid hex color (e.g. #1f2937)." };
    }
  }
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : true;

  return {
    ok: true,
    config: {
      id,
      label,
      kind,
      scope,
      ...(endpoint ? { endpoint } : {}),
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(binary ? { binary } : {}),
      ...(args ? { args } : {}),
      models,
      ...(crew ? { crew } : {}),
      enabled,
    },
  };
}

export class ConnectorRegistry {
  private readonly adapters = new Map<ConnectorId, ConnectorAdapter>();
  private readonly healthCache = new Map<ConnectorId, ConnectorHealth>();
  private readonly uselessReasons = new Map<ConnectorId, string>();
  private readonly provenIds = new Set<ConnectorId>();
  private readonly disabledIds = new Set<ConnectorId>();
  private readonly customConfigs = new Map<ConnectorId, CustomConnectorConfig>();
  private primaryConnectorId: ConnectorId | null;
  private readonly configFile: string | null;
  private readonly fetchImpl?: typeof globalThis.fetch;
  private readonly runner?: CliRunner;
  private readonly env?: NodeJS.ProcessEnv;
  private readonly clock: () => Date;
  private configMutex: Promise<void> = Promise.resolve();
  readonly egressPolicy?: EgressPolicyStore;
  readonly routing: RoutingStore;

  constructor(options: ConnectorRegistryOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
    this.egressPolicy = options.egressPolicy;
    this.configFile = options.configFile ? resolve(options.configFile) : null;
    this.primaryConnectorId = options.primaryConnectorId ?? null;
    this.fetchImpl = options.fetch;
    this.runner = options.runner;
    this.env = options.env;
    this.routing = new RoutingStore({ ...options.routing, clock: this.clock });
    const initial = options.adapters ?? [
      createHermesAdapter({ clock: this.clock, runner: this.runner }),
      createClaudeAdapter({ clock: this.clock, runner: this.runner }),
      createCodexAdapter({ clock: this.clock, runner: this.runner }),
      createAgyAdapter({ clock: this.clock, runner: this.runner }),
    ];
    for (const adapter of initial) {
      this.register(adapter);
    }
  }

  private async withConfigLock<T>(fn: () => Promise<T>): Promise<T> {
    const prior = this.configMutex;
    let release!: () => void;
    this.configMutex = new Promise<void>((r) => {
      release = r;
    });
    await prior;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  register(adapter: ConnectorAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  unregister(id: ConnectorId): boolean {
    this.healthCache.delete(id);
    this.uselessReasons.delete(id);
    this.provenIds.delete(id);
    this.disabledIds.delete(id);
    this.customConfigs.delete(id);
    if (this.primaryConnectorId === id) {
      this.primaryConnectorId = null;
    }
    return this.adapters.delete(id);
  }

  get(id: ConnectorId): ConnectorAdapter | undefined {
    return this.adapters.get(id);
  }

  listAdapters(): ConnectorAdapter[] {
    return [...this.adapters.values()];
  }

  listEnabledAdapters(): ConnectorAdapter[] {
    return [...this.adapters.values()].filter((a) => !this.disabledIds.has(a.id));
  }

  isEnabled(id: ConnectorId): boolean {
    return this.adapters.has(id) && !this.disabledIds.has(id);
  }

  isCustom(id: ConnectorId): boolean {
    return this.customConfigs.has(id);
  }

  listCustomConfigs(): CustomConnectorConfig[] {
    return [...this.customConfigs.values()].map((c) => structuredClone(c));
  }

  getCustomConfig(id: ConnectorId): CustomConnectorConfig | null {
    const cfg = this.customConfigs.get(id);
    return cfg ? structuredClone(cfg) : null;
  }

  enabledConnectorIds(): ReadonlySet<ConnectorId> {
    const out = new Set<ConnectorId>();
    for (const id of this.adapters.keys()) {
      if (!this.disabledIds.has(id)) out.add(id);
    }
    return out;
  }

  disabledConnectorIds(): ReadonlySet<ConnectorId> {
    return new Set(this.disabledIds);
  }

  getPrimaryConnectorId(): ConnectorId | null {
    if (this.primaryConnectorId && this.isEnabled(this.primaryConnectorId)) {
      return this.primaryConnectorId;
    }
    for (const id of this.adapters.keys()) {
      if (!this.disabledIds.has(id)) return id;
    }
    return null;
  }

  async setPrimaryConnector(
    id: ConnectorId,
  ): Promise<{ ok: true; primaryConnectorId: ConnectorId } | { ok: false; code: string; cause: string }> {
    return this.withConfigLock(async () => {
      if (!this.adapters.has(id)) {
        return { ok: false, code: "connector_not_found", cause: `Connector '${id}' is not registered.` };
      }
      if (!this.isEnabled(id)) {
        return { ok: false, code: "connector_disabled", cause: `Connector '${id}' is disabled.` };
      }
      this.primaryConnectorId = id;
      await this.saveConfigUnlocked();
      return { ok: true, primaryConnectorId: id };
    });
  }

  async setEnabled(id: ConnectorId, enabled: boolean): Promise<boolean> {
    return this.withConfigLock(async () => {
      if (!this.adapters.has(id)) return false;
      if (enabled) {
        this.disabledIds.delete(id);
      } else {
        this.disabledIds.add(id);
      }
      const custom = this.customConfigs.get(id);
      if (custom) {
        custom.enabled = enabled;
      }
      await this.saveConfigUnlocked();
      return true;
    });
  }

  private buildCustomAdapter(config: CustomConnectorConfig): ConnectorAdapter {
    return createCustomConnectorAdapter(config, {
      fetch: this.fetchImpl,
      runner: this.runner,
      env: this.env,
      egressPolicy: this.egressPolicy,
      clock: this.clock,
    });
  }

  async addCustomConnector(config: CustomConnectorConfig): Promise<ConnectorAdapter> {
    return this.withConfigLock(async () => {
      const check = validateCustomConnectorConfig(config);
      if (!check.ok) {
        throw new Error(`${check.code}: ${check.cause}`);
      }
      const normalized = check.config;
      if (
        BUILT_IN_CONNECTOR_IDS.has(normalized.id.toLowerCase()) ||
        (this.adapters.has(normalized.id) && !this.customConfigs.has(normalized.id))
      ) {
        throw new Error(`reserved_connector_id: Connector id '${normalized.id}' is reserved for a built-in connector.`);
      }
      const adapter = this.buildCustomAdapter(normalized);
      this.customConfigs.set(normalized.id, structuredClone(normalized));
      this.register(adapter);
      this.healthCache.delete(normalized.id);
      this.uselessReasons.delete(normalized.id);
      this.provenIds.delete(normalized.id);
      if (normalized.enabled === false) {
        this.disabledIds.add(normalized.id);
      } else {
        this.disabledIds.delete(normalized.id);
      }
      if (this.egressPolicy && adapter.egress?.host && adapter.egress?.trigger) {
        await this.egressPolicy.registerTarget(adapter.egress.host, adapter.egress.trigger);
      }
      await this.saveConfigUnlocked();
      return adapter;
    });
  }

  async updateCustomConnector(
    id: ConnectorId,
    patch: Partial<Omit<CustomConnectorConfig, "id">>,
  ): Promise<ConnectorAdapter | null> {
    return this.withConfigLock(async () => {
      const existing = this.customConfigs.get(id);
      if (!existing) return null;
      const oldAdapter = this.adapters.get(id);
      const merged: CustomConnectorConfig = {
        ...structuredClone(existing),
        ...structuredClone(patch),
        id,
        ...(patch.crew ? { crew: { ...existing.crew, ...patch.crew } } : {}),
      };
      const check = validateCustomConnectorConfig(merged);
      if (!check.ok) {
        throw new Error(`${check.code}: ${check.cause}`);
      }
      const normalized = check.config;
      const adapter = this.buildCustomAdapter(normalized);
      this.customConfigs.set(id, structuredClone(normalized));
      this.register(adapter);
      this.healthCache.delete(id);
      this.uselessReasons.delete(id);
      this.provenIds.delete(id);
      if (normalized.enabled === false) {
        this.disabledIds.add(id);
      } else {
        this.disabledIds.delete(id);
      }
      if (this.egressPolicy && existing.endpoint !== normalized.endpoint) {
        if (oldAdapter?.egress?.host && oldAdapter.egress.trigger) {
          await this.egressPolicy.setTarget(oldAdapter.egress.host, oldAdapter.egress.trigger, false);
        }
        if (adapter.egress?.host && adapter.egress.trigger && oldAdapter?.egress?.host !== adapter.egress.host) {
          await this.egressPolicy.registerTarget(adapter.egress.host, adapter.egress.trigger);
        }
      }
      await this.saveConfigUnlocked();
      return adapter;
    });
  }

  async removeCustomConnector(id: ConnectorId): Promise<boolean> {
    return this.withConfigLock(async () => {
      if (!this.customConfigs.has(id)) return false;
      this.unregister(id);
      await this.saveConfigUnlocked();
      return true;
    });
  }

  async loadConfig(): Promise<ConnectorRegistryConfig> {
    const fallback: ConnectorRegistryConfig = {
      version: 1,
      primaryConnectorId: this.primaryConnectorId,
      disabledIds: [...this.disabledIds],
      customConnectors: this.listCustomConfigs(),
    };
    if (!this.configFile) return fallback;
    try {
      const raw = await readFile(this.configFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<ConnectorRegistryConfig>;
      if (parsed && typeof parsed === "object") {
        for (const existingCustomId of [...this.customConfigs.keys()]) {
          this.unregister(existingCustomId);
        }
        this.customConfigs.clear();
        if (Array.isArray(parsed.customConnectors)) {
          for (const item of parsed.customConnectors) {
            const check = validateCustomConnectorConfig(item);
            if (!check.ok) continue;
            const cfg = check.config;
            if (BUILT_IN_CONNECTOR_IDS.has(cfg.id.toLowerCase())) continue;
            this.customConfigs.set(cfg.id, structuredClone(cfg));
            this.register(this.buildCustomAdapter(cfg));
            if (cfg.enabled === false) this.disabledIds.add(cfg.id);
          }
        }
        this.disabledIds.clear();
        if (Array.isArray(parsed.disabledIds)) {
          for (const id of parsed.disabledIds) {
            if (typeof id === "string" && id.trim()) {
              this.disabledIds.add(id);
            }
          }
        }
        for (const cfg of this.customConfigs.values()) {
          cfg.enabled = !this.disabledIds.has(cfg.id);
        }
        if (typeof parsed.primaryConnectorId === "string" || parsed.primaryConnectorId === null) {
          this.primaryConnectorId = parsed.primaryConnectorId;
        }
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT" && !(err instanceof SyntaxError)) {
        throw err;
      }
    }
    return {
      version: 1,
      primaryConnectorId: this.primaryConnectorId,
      disabledIds: [...this.disabledIds],
      customConnectors: this.listCustomConfigs(),
    };
  }

  private async saveConfigUnlocked(): Promise<void> {
    if (!this.configFile) return;
    const filePath = this.configFile;
    const payload: ConnectorRegistryConfig = {
      version: 1,
      primaryConnectorId: this.primaryConnectorId,
      disabledIds: [...this.disabledIds],
      customConnectors: this.listCustomConfigs(),
    };
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${randomUUID()}`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tmp, "wx", 0o600);
      await handle.writeFile(JSON.stringify(payload, null, 2));
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tmp, filePath);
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

  async saveConfig(): Promise<void> {
    if (!this.configFile) return;
    await this.withConfigLock(() => this.saveConfigUnlocked());
  }

  async resolveRoute(opts: {
    category?: string;
    preferredConnectorId?: ConnectorId;
    preferredModelId?: string;
  } = {}): Promise<RouteRecord> {
    const primaryId = this.getPrimaryConnectorId();
    let primaryModelId: string | undefined;
    if (primaryId) {
      const primaryAdapter = this.adapters.get(primaryId);
      if (primaryAdapter) {
        const models = await primaryAdapter.models().catch(() => []);
        primaryModelId = models[0]?.id;
      }
    }
    return this.routing.prepareRoute({
      category: opts.category,
      preferredConnectorId: opts.preferredConnectorId,
      preferredModelId: opts.preferredModelId,
      availableConnectors: this.enabledConnectorIds(),
      disabledConnectors: this.disabledConnectorIds(),
      primaryConnectorId: primaryId,
      primaryModelId,
      skipUseless: this.uselessConnectorIds(),
    });
  }

  /**
   * A-035: A bridge that is connected/installed but answers calls with errors
   * transitions immediately (within one call) to "connected_useless".
   */
  recordTransportFailure(id: ConnectorId, detail: string): ConnectorHealth | null {
    const adapter = this.adapters.get(id);
    if (!adapter) return null;
    this.uselessReasons.set(id, detail);
    this.provenIds.delete(id);
    const prev = this.healthCache.get(id);
    const next: ConnectorHealth = {
      id,
      installed: prev?.installed ?? true,
      signedIn: prev?.signedIn ?? true,
      proven: false,
      transportState: "connected_useless",
      version: prev?.version ?? null,
      minVersion: adapter.minVersion,
      detail: `Connected but failing calls: ${detail}`,
      checkedAt: this.clock().toISOString(),
    };
    this.healthCache.set(id, next);
    return next;
  }

  recordTransportSuccess(id: ConnectorId): ConnectorHealth | null {
    const adapter = this.adapters.get(id);
    if (!adapter) return null;
    this.uselessReasons.delete(id);
    this.provenIds.add(id);
    const prev = this.healthCache.get(id);
    const next: ConnectorHealth = {
      id,
      installed: prev?.installed ?? true,
      signedIn: prev?.signedIn ?? true,
      proven: true,
      transportState: "ready",
      version: prev?.version ?? adapter.minVersion,
      minVersion: adapter.minVersion,
      detail: `${adapter.label} proven to answer.`,
      checkedAt: this.clock().toISOString(),
    };
    this.healthCache.set(id, next);
    return next;
  }

  uselessConnectorIds(): ReadonlySet<ConnectorId> {
    return new Set(this.uselessReasons.keys());
  }

  async probe(id: ConnectorId, opts?: { signal?: AbortSignal }): Promise<ConnectorHealth | null> {
    const adapter = this.adapters.get(id);
    if (!adapter) return null;
    const probeOpts = opts?.signal ? opts : { signal: AbortSignal.timeout(10_000) };
    let health: ConnectorHealth;
    if (this.egressPolicy) {
      if (!adapter.egress?.host || !adapter.egress?.trigger) {
        health = {
          id: adapter.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: null,
          minVersion: adapter.minVersion,
          detail: `${adapter.label} has no declared egress host/trigger; probe refused (fail-closed).`,
          checkedAt: this.clock().toISOString(),
        };
        this.healthCache.set(id, health);
        return health;
      }
      try {
        health = await runWithEgressPolicy(
          this.egressPolicy,
          adapter.egress.host,
          adapter.egress.trigger,
          () => adapter.detect(probeOpts),
        );
      } catch (err: unknown) {
        const detail =
          err instanceof EgressDeniedError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Outbound probe denied by egress policy.";
        health = {
          id: adapter.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: null,
          minVersion: adapter.minVersion,
          detail,
          checkedAt: this.clock().toISOString(),
        };
        this.healthCache.set(id, health);
        return health;
      }
    } else {
      health = await adapter.detect(probeOpts);
    }
    const uselessDetail = this.uselessReasons.get(id);
    const merged: ConnectorHealth =
      uselessDetail && health.transportState === "ready"
        ? {
            ...health,
            proven: false,
            transportState: "connected_useless",
            detail: `Connected but failing calls: ${uselessDetail}`,
          }
        : {
            ...health,
            proven: health.proven || (health.transportState === "ready" && this.provenIds.has(id)),
          };
    this.healthCache.set(id, merged);
    return merged;
  }

  getCachedHealth(id: ConnectorId): ConnectorHealth | null {
    return this.healthCache.get(id) ?? null;
  }

  async snapshot(opts?: { probe?: boolean; signal?: AbortSignal }): Promise<ConnectorSnapshot[]> {
    const out: ConnectorSnapshot[] = [];
    const primaryId = this.getPrimaryConnectorId();
    for (const adapter of this.adapters.values()) {
      const health =
        opts?.probe || !this.healthCache.has(adapter.id)
          ? (await this.probe(adapter.id, { signal: opts?.signal }))!
          : this.healthCache.get(adapter.id)!;
      const models = await adapter.models({ signal: opts?.signal }).catch(() => []);
      out.push({
        id: adapter.id,
        label: adapter.label,
        protocol: adapter.protocol,
        scope: adapter.scope,
        capabilities: adapter.capabilities,
        crew: adapter.crew,
        ...(adapter.egress ? { egress: adapter.egress } : {}),
        health,
        models,
        enabled: this.isEnabled(adapter.id),
        custom: this.isCustom(adapter.id),
        primary: adapter.id === primaryId,
      });
    }
    return out;
  }

  validateAttachments(id: ConnectorId, attachments: Parameters<typeof validateAttachmentsForAdapter>[1]) {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      return {
        ok: false as const,
        error: {
          code: "connector_not_found",
          cause: `Connector '${id}' is not registered.`,
          fix: "Select an available connector.",
          action: "switch_model" as const,
          retryable: false,
        },
      };
    }
    return validateAttachmentsForAdapter(adapter, attachments);
  }
}
