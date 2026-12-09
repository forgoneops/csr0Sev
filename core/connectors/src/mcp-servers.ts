import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { normalizeEgressHost, type EgressPolicyStore } from "../../egress/src/index.ts";

export type McpTransport = "stdio" | "http";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envKeys?: string[];
  enabled: boolean;
  allowedConnectors: string[] | "*";
  createdAt: string;
  updatedAt: string;
}

export interface McpServerInput {
  id: string;
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envKeys?: string[];
  enabled?: boolean;
  allowedConnectors?: string[] | "*";
}

export type McpServerPatch = Partial<Omit<McpServerConfig, "id" | "createdAt" | "updatedAt">>;

export interface McpServerRegistryOptions {
  filePath?: string;
  egressPolicy?: EgressPolicyStore;
  clock?: () => Date;
}

interface PersistedMcpServers {
  version: 1;
  servers: McpServerConfig[];
}

const MCP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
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

export type McpServerValidationResult =
  | {
      ok: true;
      config: Omit<McpServerConfig, "createdAt" | "updatedAt"> & {
        createdAt?: string;
        updatedAt?: string;
      };
    }
  | { ok: false; code: string; cause: string };

export function mcpEgressTrigger(id: string): string {
  return `mcp:${id}`;
}

function extractUrlHost(urlString: string): string | null {
  try {
    const u = new URL(urlString);
    return normalizeEgressHost(u.host);
  } catch {
    return null;
  }
}

export function validateMcpServerConfig(raw: unknown): McpServerValidationResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "invalid_config", cause: "MCP server config must be an object." };
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.id !== "string" || !MCP_ID_RE.test(obj.id)) {
    return {
      ok: false,
      code: "invalid_id",
      cause: "MCP server id must match /^[a-z0-9][a-z0-9_-]{0,63}$/.",
    };
  }
  const id = obj.id;

  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  if (!name || CONTROL_CHAR_RE.test(name)) {
    return {
      ok: false,
      code: "invalid_name",
      cause: "MCP server name must be a non-empty string without control characters.",
    };
  }

  if (obj.transport !== "stdio" && obj.transport !== "http") {
    return {
      ok: false,
      code: "invalid_transport",
      cause: "MCP server transport must be 'stdio' or 'http'.",
    };
  }
  const transport: McpTransport = obj.transport;

  let command: string | undefined;
  if (obj.command !== undefined) {
    if (typeof obj.command !== "string" || obj.command.length === 0) {
      return { ok: false, code: "invalid_command", cause: "MCP server command must be a non-empty string." };
    }
    if (/\s/.test(obj.command) || CONTROL_CHAR_RE.test(obj.command)) {
      return {
        ok: false,
        code: "invalid_command",
        cause: "MCP server command must not contain whitespace, NUL, or control characters.",
      };
    }
    const base = obj.command.split(/[\\/]/).pop()?.toLowerCase() ?? "";
    if (!base || FORBIDDEN_SHELL_BINARIES.has(base)) {
      return {
        ok: false,
        code: "invalid_command",
        cause: `Shell interpreter '${base || obj.command}' is not allowed as an MCP server command.`,
      };
    }
    command = obj.command;
  }
  if (transport === "stdio" && !command) {
    return {
      ok: false,
      code: "missing_command",
      cause: "MCP server with 'stdio' transport requires a command.",
    };
  }

  let args: string[] | undefined;
  if (obj.args !== undefined) {
    if (!Array.isArray(obj.args) || !obj.args.every((a) => typeof a === "string")) {
      return { ok: false, code: "invalid_args", cause: "MCP server args must be an array of strings." };
    }
    if (obj.args.some((a) => CONTROL_CHAR_RE.test(a))) {
      return {
        ok: false,
        code: "invalid_args",
        cause: "MCP server args must not contain NUL or control characters.",
      };
    }
    args = [...obj.args];
  }

  let url: string | undefined;
  if (obj.url !== undefined) {
    if (typeof obj.url !== "string" || !obj.url.trim() || CONTROL_CHAR_RE.test(obj.url)) {
      return { ok: false, code: "invalid_url", cause: "MCP server url must be a valid HTTP(S) URL." };
    }
    const trimmedUrl = obj.url.trim();
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, code: "invalid_url", cause: "MCP server url must use http:// or https://." };
      }
      if (parsed.username || parsed.password) {
        return {
          ok: false,
          code: "invalid_url",
          cause: "MCP server url must not include embedded username or password.",
        };
      }
      normalizeEgressHost(parsed.host);
    } catch {
      return { ok: false, code: "invalid_url", cause: "MCP server url must be a valid HTTP(S) URL." };
    }
    url = trimmedUrl;
  }
  if (transport === "http" && !url) {
    return {
      ok: false,
      code: "missing_url",
      cause: "MCP server with 'http' transport requires a url.",
    };
  }

  let envKeys: string[] | undefined;
  if (obj.envKeys !== undefined) {
    if (!Array.isArray(obj.envKeys) || !obj.envKeys.every((k) => typeof k === "string")) {
      return { ok: false, code: "invalid_env_keys", cause: "envKeys must be an array of environment variable names." };
    }
    const seen = new Set<string>();
    const validated: string[] = [];
    for (const key of obj.envKeys) {
      if (!ENV_KEY_RE.test(key)) {
        return {
          ok: false,
          code: "invalid_env_keys",
          cause: `Invalid envKey '${key}': must match /^[A-Za-z_][A-Za-z0-9_]{0,127}$/ (variable names only, never raw secrets).`,
        };
      }
      if (!seen.has(key)) {
        seen.add(key);
        validated.push(key);
      }
    }
    envKeys = validated;
  }

  if (obj.enabled !== undefined && typeof obj.enabled !== "boolean") {
    return { ok: false, code: "invalid_enabled", cause: "enabled must be a boolean." };
  }
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : true;

  let allowedConnectors: string[] | "*" = "*";
  if (obj.allowedConnectors !== undefined) {
    if (obj.allowedConnectors === "*") {
      allowedConnectors = "*";
    } else if (Array.isArray(obj.allowedConnectors)) {
      const seen = new Set<string>();
      const normalized: string[] = [];
      for (const item of obj.allowedConnectors) {
        if (typeof item !== "string" || !item.trim() || CONTROL_CHAR_RE.test(item)) {
          return {
            ok: false,
            code: "invalid_allowed_connectors",
            cause: "allowedConnectors must be '*' or an array of non-empty connector IDs.",
          };
        }
        const trimmed = item.trim();
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          normalized.push(trimmed);
        }
      }
      allowedConnectors = normalized;
    } else {
      return {
        ok: false,
        code: "invalid_allowed_connectors",
        cause: "allowedConnectors must be '*' or an array of connector IDs.",
      };
    }
  }

  const createdAt = typeof obj.createdAt === "string" && obj.createdAt.trim() ? obj.createdAt : undefined;
  const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt.trim() ? obj.updatedAt : undefined;

  return {
    ok: true,
    config: {
      id,
      name,
      transport,
      ...(transport === "stdio" && command ? { command } : {}),
      ...(transport === "stdio" && args ? { args } : {}),
      ...(transport === "http" && url ? { url } : {}),
      ...(envKeys ? { envKeys } : {}),
      enabled,
      allowedConnectors,
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    },
  };
}

export class McpServerRegistry {
  private readonly servers = new Map<string, McpServerConfig>();
  private readonly filePath: string | null;
  private readonly egressPolicy?: EgressPolicyStore;
  private readonly clock: () => Date;
  private mutex: Promise<void> = Promise.resolve();

  constructor(options: McpServerRegistryOptions = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.egressPolicy = options.egressPolicy;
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

  async load(): Promise<McpServerConfig[]> {
    return this.withLock(async () => {
      this.servers.clear();
      if (!this.filePath) return [];
      try {
        const raw = await readFile(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<PersistedMcpServers>;
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.servers)) {
          const now = this.clock().toISOString();
          for (const candidate of parsed.servers) {
            const check = validateMcpServerConfig(candidate);
            if (!check.ok) continue;
            const cfg: McpServerConfig = {
              ...check.config,
              createdAt: check.config.createdAt ?? now,
              updatedAt: check.config.updatedAt ?? now,
            };
            this.servers.set(cfg.id, structuredClone(cfg));
            if (this.egressPolicy && cfg.transport === "http" && cfg.url) {
              const host = extractUrlHost(cfg.url);
              if (host) {
                await this.egressPolicy.registerTarget(host, mcpEgressTrigger(cfg.id));
              }
            }
          }
        }
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT" && !(err instanceof SyntaxError)) {
          throw err;
        }
      }
      return this.list();
    });
  }

  list(): McpServerConfig[] {
    return [...this.servers.values()].map((s) => structuredClone(s));
  }

  get(id: string): McpServerConfig | null {
    const found = this.servers.get(id);
    return found ? structuredClone(found) : null;
  }

  listForConnector(connectorId: string): McpServerConfig[] {
    const out: McpServerConfig[] = [];
    for (const server of this.servers.values()) {
      if (!server.enabled) continue;
      if (server.allowedConnectors === "*" || server.allowedConnectors.includes(connectorId)) {
        out.push(structuredClone(server));
      }
    }
    return out;
  }

  async add(input: McpServerInput): Promise<McpServerConfig> {
    return this.withLock(async () => {
      const check = validateMcpServerConfig(input);
      if (!check.ok) {
        throw new Error(`${check.code}: ${check.cause}`);
      }
      if (this.servers.has(check.config.id)) {
        throw new Error(`duplicate_id: MCP server '${check.config.id}' already exists.`);
      }
      const now = this.clock().toISOString();
      const record: McpServerConfig = {
        ...check.config,
        createdAt: now,
        updatedAt: now,
      };
      if (this.egressPolicy && record.transport === "http" && record.url) {
        const host = extractUrlHost(record.url);
        if (host) {
          await this.egressPolicy.registerTarget(host, mcpEgressTrigger(record.id));
        }
      }
      this.servers.set(record.id, structuredClone(record));
      await this.persistUnlocked();
      return structuredClone(record);
    });
  }

  async update(id: string, patch: McpServerPatch): Promise<McpServerConfig | null> {
    return this.withLock(async () => {
      const existing = this.servers.get(id);
      if (!existing) return null;

      const nextTransport = patch.transport ?? existing.transport;
      const merged: Record<string, unknown> = {
        ...structuredClone(existing),
        ...structuredClone(patch),
        id,
      };
      if (nextTransport === "http" && existing.transport === "stdio") {
        if (patch.command === undefined) delete merged.command;
        if (patch.args === undefined) delete merged.args;
      } else if (nextTransport === "stdio" && existing.transport === "http") {
        if (patch.url === undefined) delete merged.url;
      }

      const check = validateMcpServerConfig(merged);
      if (!check.ok) {
        throw new Error(`${check.code}: ${check.cause}`);
      }

      const now = this.clock().toISOString();
      const updated: McpServerConfig = {
        ...check.config,
        createdAt: existing.createdAt,
        updatedAt: now,
      };

      const oldHost = existing.transport === "http" && existing.url ? extractUrlHost(existing.url) : null;
      const newHost = updated.transport === "http" && updated.url ? extractUrlHost(updated.url) : null;

      if (this.egressPolicy && oldHost !== newHost) {
        const trigger = mcpEgressTrigger(id);
        if (oldHost) {
          await this.egressPolicy.setTarget(oldHost, trigger, false);
        }
        if (newHost) {
          await this.egressPolicy.registerTarget(newHost, trigger);
        }
      }

      this.servers.set(id, structuredClone(updated));
      await this.persistUnlocked();
      return structuredClone(updated);
    });
  }

  async setEnabled(id: string, enabled: boolean): Promise<McpServerConfig | null> {
    if (typeof enabled !== "boolean") {
      throw new Error("invalid_enabled: enabled must be a boolean.");
    }
    return this.update(id, { enabled });
  }

  async remove(id: string): Promise<boolean> {
    return this.withLock(async () => {
      const existing = this.servers.get(id);
      if (!existing) return false;
      this.servers.delete(id);
      if (this.egressPolicy && existing.transport === "http" && existing.url) {
        const oldHost = extractUrlHost(existing.url);
        if (oldHost) {
          await this.egressPolicy.setTarget(oldHost, mcpEgressTrigger(id), false);
        }
      }
      await this.persistUnlocked();
      return true;
    });
  }

  private async persistUnlocked(): Promise<void> {
    if (!this.filePath) return;
    const payload: PersistedMcpServers = {
      version: 1,
      servers: this.list(),
    };
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${randomUUID()}`;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tmp, "wx", 0o600);
      await handle.writeFile(JSON.stringify(payload, null, 2));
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
}
