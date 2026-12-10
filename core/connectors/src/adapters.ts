import {
  EgressDeniedError,
  runWithEgressPolicy,
  type EgressPolicyStore,
} from "../../egress/src/index.ts";
import { resolveSpawnArgv, SpawnResolveError } from "../../platform/src/index.ts";
import type {
  AttachmentInput,
  ConnectorAdapter,
  ConnectorCapabilities,
  ConnectorEgressTarget,
  ConnectorEvent,
  ConnectorHealth,
  ConnectorId,
  ConnectorModel,
  ConnectorPreset,
  ConnectorProtocol,
  ConnectorScope,
  ConnectorTurnRequest,
  CrewMemberInfo,
  CustomConnectorConfig,
  StructuredConnectorError,
} from "./types.ts";

export interface CliExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  notFound?: boolean;
}

export interface CliStreamOptions {
  signal?: AbortSignal;
  stdin?: string;
}

export interface CliRunner {
  exec(binary: string, args: string[], opts?: { signal?: AbortSignal }): Promise<CliExecResult>;
  streamLines(binary: string, args: string[], opts?: CliStreamOptions): AsyncIterable<string>;
}

/**
 * argv for Bun.spawn. On Windows this resolves PATHEXT and npm `.cmd` shims without a shell
 * (see core/platform). A missing binary surfaces as ENOENT, exactly like Bun.spawn on POSIX.
 */
function spawnArgv(binary: string, args: string[]): string[] {
  try {
    return resolveSpawnArgv(binary, args);
  } catch (err) {
    if (err instanceof SpawnResolveError && err.code === "not_found") {
      throw Object.assign(new Error(err.message), { code: "ENOENT" });
    }
    throw err;
  }
}

export function createBunCliRunner(): CliRunner {
  return {
    async exec(binary, args, opts) {
      try {
        const proc = Bun.spawn(spawnArgv(binary, args), {
          stdout: "pipe",
          stderr: "pipe",
          stdin: "ignore",
        });
        const onAbort = () => {
          try {
            proc.kill();
          } catch {}
        };
        opts?.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const [stdout, stderr, exitCode] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
          ]);
          return { exitCode, stdout, stderr };
        } finally {
          opts?.signal?.removeEventListener("abort", onAbort);
        }
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT") {
          return { exitCode: 127, stdout: "", stderr: `${binary}: not found`, notFound: true };
        }
        return { exitCode: 1, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
      }
    },
    async *streamLines(binary, args, opts) {
      if (opts?.signal?.aborted) return;
      const proc = Bun.spawn(spawnArgv(binary, args), {
        stdout: "pipe",
        stderr: "pipe",
        stdin: opts?.stdin !== undefined ? "pipe" : "ignore",
      });
      if (opts?.stdin !== undefined && proc.stdin) {
        proc.stdin.write(opts.stdin);
        proc.stdin.end();
      }
      const onAbort = () => {
        try {
          proc.kill();
        } catch {}
      };
      opts?.signal?.addEventListener("abort", onAbort, { once: true });
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx = buffer.indexOf("\n");
          while (idx !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line) yield line;
            idx = buffer.indexOf("\n");
          }
        }
        const tail = buffer.trim();
        if (tail) yield tail;
        const exitCode = await proc.exited;
        if (exitCode !== 0 && !opts?.signal?.aborted) {
          const stderr = await new Response(proc.stderr).text();
          throw new Error(stderr.trim() || `${binary} exited with code ${exitCode}`);
        }
      } finally {
        opts?.signal?.removeEventListener("abort", onAbort);
        reader.releaseLock();
        if (proc.exitCode === null) {
          try {
            proc.kill();
          } catch {}
        }
      }
    },
  };
}

export function parseSemver(raw: string): [number, number, number] | null {
  const match = raw.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isVersionSupported(version: string | null, minVersion: string): boolean {
  if (!version) return false;
  const actual = parseSemver(version);
  const minimum = parseSemver(minVersion);
  if (!actual || !minimum) return false;
  for (let i = 0; i < 3; i++) {
    if (actual[i]! > minimum[i]!) return true;
    if (actual[i]! < minimum[i]!) return false;
  }
  return true;
}

export function supportsAttachment(capabilities: ConnectorCapabilities, mimeType: string): boolean {
  const normalized = mimeType.trim().toLowerCase();
  if (!normalized) return false;
  for (const allowed of capabilities.attachments) {
    const pattern = allowed.trim().toLowerCase();
    if (pattern === "*" || pattern === "*/*") return true;
    if (pattern.endsWith("/*")) {
      const prefix = pattern.slice(0, -1);
      if (normalized.startsWith(prefix)) return true;
    } else if (pattern === normalized) {
      return true;
    }
  }
  return false;
}

export function validateAttachmentsForAdapter(
  adapter: Pick<ConnectorAdapter, "id" | "label" | "capabilities">,
  attachments: AttachmentInput[] | undefined,
): { ok: true } | { ok: false; error: StructuredConnectorError } {
  if (!attachments || attachments.length === 0) return { ok: true };
  for (const att of attachments) {
    if (!supportsAttachment(adapter.capabilities, att.mimeType)) {
      return {
        ok: false,
        error: {
          code: "attachment_unsupported",
          cause: `${adapter.label} does not accept '${att.mimeType}' (${att.name}).`,
          fix: `Remove '${att.name}' or switch to an agent that supports ${att.mimeType}.`,
          action: "switch_model",
          retryable: false,
        },
      };
    }
  }
  return { ok: true };
}

export interface CliAdapterConfig {
  id: ConnectorId;
  label: string;
  binary: string;
  protocol: ConnectorProtocol;
  scope: ConnectorScope;
  minVersion: string;
  capabilities: ConnectorCapabilities;
  crew: CrewMemberInfo;
  egress: ConnectorEgressTarget;
  defaultModels: ConnectorModel[];
  versionArgs: string[];
  authCheckArgs?: string[];
  buildTurnArgs: (req: ConnectorTurnRequest) => string[];
  parseLine: (line: string) => ConnectorEvent | null;
  runner?: CliRunner;
  clock?: () => Date;
}

function parseGenericJsonEvent(line: string): ConnectorEvent | null {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const type = typeof obj.type === "string" ? obj.type : "";
  if (type === "delta" && typeof obj.text === "string") return { type: "delta", text: obj.text };
  if (type === "text" && typeof obj.text === "string") return { type: "delta", text: obj.text };
  if (type === "assistant" && typeof obj.message === "string") return { type: "delta", text: obj.message };
  // Claude Code --include-partial-messages: token deltas arrive as stream_event content_block_delta.
  if (type === "stream_event" && obj.event && typeof obj.event === "object") {
    const delta = (obj.event as { delta?: { type?: string; text?: string; thinking?: string } }).delta;
    if (delta?.type === "text_delta" && typeof delta.text === "string") return { type: "delta", text: delta.text };
    if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") return { type: "thinking", text: delta.thinking };
    return null;
  }
  // Codex exec --json: finished items carry the text.
  if (type === "item.completed" && obj.item && typeof obj.item === "object") {
    const item = obj.item as { type?: string; text?: string };
    if (item.type === "agent_message" && typeof item.text === "string") return { type: "delta", text: item.text };
    if (item.type === "reasoning" && typeof item.text === "string") return { type: "thinking", text: item.text };
    return null;
  }
  if (type === "turn.failed" && obj.error && typeof obj.error === "object") {
    const message = (obj.error as { message?: unknown }).message;
    return parseGenericJsonEvent(JSON.stringify({ type: "error", message: typeof message === "string" ? message : "Codex turn failed" }));
  }
  if (type === "thinking" && typeof obj.text === "string") return { type: "thinking", text: obj.text };
  if (type === "tool_call" && typeof obj.name === "string") {
    return {
      type: "tool_call",
      id: typeof obj.id === "string" ? obj.id : `tool-${Date.now()}`,
      name: obj.name,
      args: obj.args && typeof obj.args === "object" ? (obj.args as Record<string, unknown>) : {},
    };
  }
  if (type === "tool_result" && typeof obj.name === "string") {
    return {
      type: "tool_result",
      id: typeof obj.id === "string" ? obj.id : `tool-${Date.now()}`,
      name: obj.name,
      result: obj.result,
      durationMs: typeof obj.durationMs === "number" ? obj.durationMs : 0,
      ...(typeof obj.error === "string" ? { error: obj.error } : {}),
    };
  }
  if (type === "approval_required" && typeof obj.toolName === "string") {
    return {
      type: "approval_required",
      toolName: obj.toolName,
      actionSummary: typeof obj.actionSummary === "string" ? obj.actionSummary : obj.toolName,
      payload: obj.payload && typeof obj.payload === "object" ? (obj.payload as Record<string, unknown>) : {},
    };
  }
  if (type === "usage") {
    return {
      type: "usage",
      inputTokens: typeof obj.inputTokens === "number" ? obj.inputTokens : 0,
      outputTokens: typeof obj.outputTokens === "number" ? obj.outputTokens : 0,
    };
  }
  if (type === "error") {
    return {
      type: "error",
      error: {
        code: typeof obj.code === "string" ? obj.code : "runtime_error",
        cause: typeof obj.cause === "string" ? obj.cause : typeof obj.message === "string" ? obj.message : "Connector runtime error",
        fix: typeof obj.fix === "string" ? obj.fix : "Inspect connector health and retry.",
        action: "retry",
        retryable: true,
      },
    };
  }
  if (type === "done" || type === "result") return { type: "done" };
  return null;
}

export function createCliConnectorAdapter(config: CliAdapterConfig): ConnectorAdapter {
  const runner = config.runner ?? createBunCliRunner();
  const clock = config.clock ?? (() => new Date());

  return {
    id: config.id,
    label: config.label,
    protocol: config.protocol,
    scope: config.scope,
    minVersion: config.minVersion,
    capabilities: config.capabilities,
    crew: config.crew,
    egress: config.egress,

    async detect(opts): Promise<ConnectorHealth> {
      const checkedAt = clock().toISOString();
      const verRes = await runner.exec(config.binary, config.versionArgs, opts);
      if (verRes.notFound || verRes.exitCode === 127) {
        return {
          id: config.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "not_installed",
          version: null,
          minVersion: config.minVersion,
          detail: `${config.binary} is not installed or not in PATH.`,
          checkedAt,
        };
      }
      if (verRes.exitCode !== 0) {
        return {
          id: config.id,
          installed: true,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: null,
          minVersion: config.minVersion,
          detail: verRes.stderr.trim() || `${config.binary} version check failed (${verRes.exitCode}).`,
          checkedAt,
        };
      }
      const parsed = parseSemver(verRes.stdout) ?? parseSemver(verRes.stderr);
      const version = parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : null;
      if (!version || !isVersionSupported(version, config.minVersion)) {
        return {
          id: config.id,
          installed: true,
          signedIn: false,
          proven: false,
          transportState: "version_unsupported",
          version,
          minVersion: config.minVersion,
          detail: version
            ? `${config.label} ${version} is below minimum supported ${config.minVersion}.`
            : `${config.label} reported an unrecognized version; refusing to guess protocol.`,
          checkedAt,
        };
      }

      if (config.authCheckArgs) {
        const authRes = await runner.exec(config.binary, config.authCheckArgs, opts);
        if (authRes.exitCode !== 0) {
          return {
            id: config.id,
            installed: true,
            signedIn: false,
            proven: false,
            transportState: "signed_out",
            version,
            minVersion: config.minVersion,
            detail: authRes.stderr.trim() || `${config.label} is installed (${version}) but signed out.`,
            checkedAt,
          };
        }
      }

      return {
        id: config.id,
        installed: true,
        signedIn: true,
        proven: false, // A-002: only a real test turn earns proven=true
        transportState: "ready",
        version,
        minVersion: config.minVersion,
        detail: `${config.label} ${version} ready.`,
        checkedAt,
      };
    },

    async models() {
      return structuredClone(config.defaultModels);
    },

    async *stream(request, opts): AsyncIterable<ConnectorEvent> {
      const check = validateAttachmentsForAdapter(this, request.attachments);
      if (!check.ok) {
        yield { type: "error", error: check.error };
        return;
      }
      const args = config.buildTurnArgs(request);
      const lastUser = [...request.messages].reverse().find((m) => m.role === "user")?.content ?? "";
      let sawDone = false;
      try {
        for await (const line of runner.streamLines(config.binary, args, { signal: opts?.signal, stdin: lastUser })) {
          if (opts?.signal?.aborted) return;
          const ev = config.parseLine(line);
          if (!ev) continue;
          if (ev.type === "done") sawDone = true;
          yield ev;
        }
        if (!sawDone && !opts?.signal?.aborted) {
          yield { type: "done" };
        }
      } catch (err: unknown) {
        if (opts?.signal?.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        yield {
          type: "error",
          error: {
            code: "connector_transport_error",
            cause: `${config.label} failed: ${message}`,
            fix: `Check ${config.binary} login and health, then retry.`,
            action: "check_connector",
            retryable: true,
          },
        };
      }
    },
  };
}

export interface AdapterFactoryOptions {
  binary?: string;
  runner?: CliRunner;
  clock?: () => Date;
}

export function createHermesAdapter(opts: AdapterFactoryOptions = {}): ConnectorAdapter {
  return createCliConnectorAdapter({
    id: "hermes",
    label: "Caesar (Hermes)",
    binary: opts.binary ?? "hermes",
    protocol: "cli",
    scope: "local",
    minVersion: "0.1.0",
    capabilities: {
      streaming: true,
      tools: true,
      thinking: true,
      attachments: ["text/*", "application/json", "application/pdf", "image/*"],
    },
    crew: {
      id: "hermes",
      name: "Caesar",
      role: { en: "Primary Operator (Hermes)", pl: "Główny Operator (Hermes)" },
      monogram: "C",
      accent: "#175b45",
      defaultRoom: "lair",
    },
    egress: { host: "127.0.0.1", trigger: "connector:hermes" },
    defaultModels: [
      { id: "hermes-caesar", label: "Hermes Caesar", provider: "Hermes", local: true, efforts: ["low", "medium", "high"] },
      { id: "hermes-fast", label: "Hermes Fast", provider: "Hermes", local: true, efforts: ["low", "medium"] },
    ],
    versionArgs: ["--version"],
    authCheckArgs: ["status", "--json"],
    buildTurnArgs: (req) => ["chat", "--json", "--model", req.model, "--session", req.sessionId],
    parseLine: parseGenericJsonEvent,
    runner: opts.runner,
    clock: opts.clock,
  });
}

// Stored CAESAR model ids -> Claude Code aliases (always the newest model of that family).
const CLAUDE_CLI_MODEL: Record<string, string> = { "claude-sonnet-4": "sonnet", "claude-opus-4": "opus", "claude-haiku-4": "haiku" };

export function createClaudeAdapter(opts: AdapterFactoryOptions = {}): ConnectorAdapter {
  return createCliConnectorAdapter({
    id: "claude",
    label: "Claude Code",
    binary: opts.binary ?? "claude",
    protocol: "cli",
    scope: "cloud",
    minVersion: "1.0.0",
    capabilities: {
      streaming: true,
      tools: true,
      thinking: true,
      attachments: ["text/*", "application/json", "image/*"],
    },
    crew: {
      id: "claude",
      name: "Claude",
      role: { en: "Builder & Architect", pl: "Budowniczy i Architekt" },
      monogram: "CL",
      accent: "#b85c38",
      defaultRoom: "lair",
    },
    egress: { host: "api.anthropic.com", trigger: "connector:claude" },
    defaultModels: [
      { id: "claude-sonnet-4", label: "Claude Sonnet", provider: "Anthropic", local: false, efforts: ["low", "medium", "high"] },
      { id: "claude-opus-4", label: "Claude Opus", provider: "Anthropic", local: false, efforts: ["medium", "high"] },
      { id: "claude-haiku-4", label: "Claude Haiku", provider: "Anthropic", local: false, efforts: ["low", "medium"] },
    ],
    versionArgs: ["--version"],
    authCheckArgs: ["auth", "status"],
    // Claude Code 2.x requires --verbose with -p + stream-json, and rejects our stored ids; pass its family aliases.
    buildTurnArgs: (req) => ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--model", CLAUDE_CLI_MODEL[req.model] ?? req.model],
    parseLine: parseGenericJsonEvent,
    runner: opts.runner,
    clock: opts.clock,
  });
}

const CODEX_ACCOUNT_DEFAULT = new Set(["gpt-5-codex", "gpt-5-codex-mini"]);

export function createCodexAdapter(opts: AdapterFactoryOptions = {}): ConnectorAdapter {
  return createCliConnectorAdapter({
    id: "codex",
    label: "Codex",
    binary: opts.binary ?? "codex",
    protocol: "cli",
    scope: "cloud",
    minVersion: "0.1.0",
    capabilities: {
      streaming: true,
      tools: true,
      thinking: true,
      attachments: ["text/*", "application/json"],
    },
    crew: {
      id: "codex",
      name: "Codex",
      role: { en: "Reviewer & Coder", pl: "Recenzent i Koder" },
      monogram: "CX",
      accent: "#2d5a7b",
      defaultRoom: "lair",
    },
    egress: { host: "api.openai.com", trigger: "connector:codex" },
    defaultModels: [
      { id: "gpt-5-codex", label: "GPT-5 Codex", provider: "OpenAI", local: false, efforts: ["low", "medium", "high"] },
      { id: "gpt-5-codex-mini", label: "GPT-5 Codex Mini", provider: "OpenAI", local: false, efforts: ["low", "medium"] },
    ],
    versionArgs: ["--version"],
    authCheckArgs: ["login", "status"],
    // Codex refuses to run outside a git repo without --skip-git-repo-check, and ChatGPT-account logins
    // reject the gpt-5-codex ids; for those, let the CLI use the account's default model.
    buildTurnArgs: (req) => ["exec", "--json", "--skip-git-repo-check", ...(CODEX_ACCOUNT_DEFAULT.has(req.model) ? [] : ["--model", req.model])],
    parseLine: parseGenericJsonEvent,
    runner: opts.runner,
    clock: opts.clock,
  });
}

export function createAgyAdapter(opts: AdapterFactoryOptions = {}): ConnectorAdapter {
  return createCliConnectorAdapter({
    id: "agy",
    label: "Antigravity (Agy)",
    binary: opts.binary ?? "agy",
    protocol: "acp",
    scope: "cloud",
    minVersion: "0.1.0",
    capabilities: {
      streaming: true,
      tools: true,
      thinking: true,
      attachments: ["text/*", "application/json", "image/*"],
    },
    crew: {
      id: "agy",
      name: "Agy",
      role: { en: "Agentic Operator", pl: "Operator Agentowy" },
      monogram: "AG",
      accent: "#5e4b8b",
      defaultRoom: "lair",
    },
    egress: { host: "antigravity.googleapis.com", trigger: "connector:agy" },
    defaultModels: [
      { id: "agy-default", label: "Agy Default", provider: "Antigravity", local: false, efforts: ["low", "medium", "high"] },
      { id: "agy-pro", label: "Agy Pro", provider: "Antigravity", local: false, efforts: ["medium", "high"] },
    ],
    versionArgs: ["--version"],
    authCheckArgs: ["auth", "status"],
    buildTurnArgs: (req) => ["run", "--format", "json", "--model", req.model],
    parseLine: parseGenericJsonEvent,
    runner: opts.runner,
    clock: opts.clock,
  });
}

// ── Runtime-Agnostic Custom Connectors & Presets ────────────────────────────

export const CONNECTOR_PRESETS: readonly ConnectorPreset[] = [
  {
    id: "grok",
    label: "Grok (xAI)",
    description: "xAI OpenAI-compatible HTTP API (set XAI_API_KEY).",
    kind: "openai-http",
    scope: "cloud",
    endpoint: "https://api.x.ai/v1",
    apiKeyEnv: "XAI_API_KEY",
    models: [
      { id: "grok-3", label: "Grok 3", provider: "xAI", local: false, efforts: ["low", "medium", "high"] },
      { id: "grok-3-mini", label: "Grok 3 Mini", provider: "xAI", local: false, efforts: ["low", "medium"] },
    ],
    crew: {
      name: "Grok",
      role: { en: "xAI Reasoning Agent", pl: "Agent xAI" },
      monogram: "GK",
      accent: "#1f2937",
      defaultRoom: "lair",
    },
  },
  {
    id: "openbot",
    label: "OpenBot",
    description: "HTTP webhook / bot server (OpenBot, OpenClaw, or custom bot).",
    kind: "webhook",
    scope: "local",
    endpoint: "http://127.0.0.1:8080/webhook",
    models: [
      { id: "openbot-default", label: "OpenBot Default", provider: "OpenBot", local: true, efforts: ["low", "medium", "high"] },
    ],
    crew: {
      name: "OpenBot",
      role: { en: "Webhook Bot Agent", pl: "Bot Webhook" },
      monogram: "OB",
      accent: "#0f766e",
      defaultRoom: "lair",
    },
  },
  {
    id: "ollama",
    label: "Ollama",
    description: "Local Ollama OpenAI-compatible server (http://127.0.0.1:11434/v1).",
    kind: "openai-http",
    scope: "local",
    endpoint: "http://127.0.0.1:11434/v1",
    models: [
      { id: "llama3.3", label: "Llama 3.3", provider: "Ollama", local: true, efforts: ["low", "medium", "high"] },
      { id: "qwen2.5-coder", label: "Qwen 2.5 Coder", provider: "Ollama", local: true, efforts: ["low", "medium", "high"] },
    ],
    crew: {
      name: "Ollama",
      role: { en: "Local Model Runtime", pl: "Lokalny Runtime Modeli" },
      monogram: "OL",
      accent: "#3f6212",
      defaultRoom: "lair",
    },
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    description: "OpenRouter multi-model HTTP gateway (set OPENROUTER_API_KEY).",
    kind: "openai-http",
    scope: "cloud",
    endpoint: "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
    models: [
      { id: "openrouter/auto", label: "OpenRouter Auto", provider: "OpenRouter", local: false, efforts: ["low", "medium", "high"] },
    ],
    crew: {
      name: "OpenRouter",
      role: { en: "Multi-Model Gateway", pl: "Bramka Wielomodelowa" },
      monogram: "OR",
      accent: "#6d28d9",
      defaultRoom: "lair",
    },
  },
  {
    id: "custom-cli",
    label: "Custom CLI Agent",
    description: "Any local CLI binary or script (OpenCode, Aider, OpenBot CLI, etc.).",
    kind: "generic-cli",
    scope: "local",
    binary: "",
    args: ["{{prompt}}"],
    models: [
      { id: "default", label: "Default", provider: "Custom CLI", local: true, efforts: ["low", "medium", "high"] },
    ],
    crew: {
      name: "Custom CLI",
      role: { en: "Custom CLI Agent", pl: "Własny Agent CLI" },
      monogram: "CL",
      accent: "#4b5563",
      defaultRoom: "lair",
    },
  },
  {
    id: "custom-http",
    label: "Custom OpenAI-Compatible HTTP",
    description: "Any OpenAI-compatible /v1 HTTP endpoint (vLLM, LM Studio, LiteLLM, etc.).",
    kind: "openai-http",
    scope: "local",
    endpoint: "http://127.0.0.1:8000/v1",
    models: [
      { id: "default", label: "Default", provider: "Custom HTTP", local: true, efforts: ["low", "medium", "high"] },
    ],
    crew: {
      name: "Custom HTTP",
      role: { en: "Custom HTTP Agent", pl: "Własny Agent HTTP" },
      monogram: "HT",
      accent: "#334155",
      defaultRoom: "lair",
    },
  },
];

export interface HttpAdapterOptions {
  fetch?: typeof globalThis.fetch;
  env?: NodeJS.ProcessEnv;
  egressPolicy?: EgressPolicyStore;
  clock?: () => Date;
}

function buildCrewInfo(config: CustomConnectorConfig): CrewMemberInfo {
  const cleanLabel = config.label.trim() || config.id;
  const monogram =
    config.crew?.monogram ??
    (cleanLabel
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 2)
      .toUpperCase() ||
      "AG");
  return {
    id: config.id,
    name: config.crew?.name ?? cleanLabel,
    role: config.crew?.role ?? { en: `${cleanLabel} Agent`, pl: `Agent ${cleanLabel}` },
    monogram,
    accent: config.crew?.accent ?? "#4b5563",
    defaultRoom: config.crew?.defaultRoom ?? "lair",
  };
}

function parseEndpointUrl(
  endpoint: string | undefined,
  opts?: { disallowQueryOrHash?: boolean },
): URL | null {
  if (!endpoint || typeof endpoint !== "string") return null;
  try {
    const parsed = new URL(endpoint.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (opts?.disallowQueryOrHash && (parsed.search || parsed.hash)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function sanitizeFetchError(err: unknown, fallback: string): string {
  if (err instanceof EgressDeniedError) return err.message;
  const raw = err instanceof Error ? err.message : fallback;
  const sanitized = raw.replace(/https?:\/\/[^\s'")\]]+/gi, (matched) => {
    try {
      const u = new URL(matched);
      return `${u.protocol}//${u.host}${u.pathname}`;
    } catch {
      return "[redacted-url]";
    }
  });
  return sanitized.trim() || fallback;
}

function extractEgressTarget(config: CustomConnectorConfig): ConnectorEgressTarget {
  const parsed = parseEndpointUrl(config.endpoint, {
    disallowQueryOrHash: config.kind === "openai-http",
  });
  return {
    host: parsed?.host || "127.0.0.1",
    trigger: `connector:${config.id}`,
  };
}

function resolveApiKey(apiKeyEnv: string | undefined, env?: NodeJS.ProcessEnv): string | undefined {
  const keyName = apiKeyEnv?.trim();
  if (!keyName) return undefined;
  const val = (env ?? process.env)[keyName];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function normalizedModels(config: CustomConnectorConfig): ConnectorModel[] {
  if (Array.isArray(config.models) && config.models.length > 0) {
    return structuredClone(config.models);
  }
  return [
    {
      id: `${config.id}-default`,
      label: `${config.label} Default`,
      provider: config.label,
      local: config.scope === "local",
      efforts: ["low", "medium", "high"],
    },
  ];
}

async function runHttpCall<T>(
  egressPolicy: EgressPolicyStore | undefined,
  egress: ConnectorEgressTarget,
  fn: () => Promise<T>,
): Promise<T> {
  if (!egressPolicy) return fn();
  return runWithEgressPolicy(egressPolicy, egress.host, egress.trigger, fn);
}

async function* readSseDataLines(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      if (signal?.aborted) return;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf("\n");
      while (idx !== -1) {
        const rawLine = buffer.slice(0, idx).replace(/\r$/, "");
        buffer = buffer.slice(idx + 1);
        if (rawLine.startsWith("data:")) {
          yield rawLine.slice(5).trim();
        }
        idx = buffer.indexOf("\n");
      }
    }
    const tail = buffer.replace(/\r$/, "").trim();
    if (tail.startsWith("data:")) {
      yield tail.slice(5).trim();
    }
  } finally {
    reader.releaseLock();
  }
}

export function createOpenAiHttpAdapter(
  config: CustomConnectorConfig,
  opts: HttpAdapterOptions = {},
): ConnectorAdapter {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const clock = opts.clock ?? (() => new Date());
  const egress = extractEgressTarget(config);
  const crew = buildCrewInfo(config);
  const capabilities: ConnectorCapabilities = {
    streaming: true,
    tools: false,
    thinking: false,
    attachments: ["text/*", "application/json"],
  };

  return {
    id: config.id,
    label: config.label,
    protocol: "http",
    scope: config.scope,
    minVersion: "1.0.0",
    capabilities,
    crew,
    egress,

    async detect(detectOpts): Promise<ConnectorHealth> {
      const checkedAt = clock().toISOString();
      const parsedUrl = parseEndpointUrl(config.endpoint, { disallowQueryOrHash: true });
      if (!parsedUrl) {
        return {
          id: config.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: null,
          minVersion: "1.0.0",
          detail: `${config.label} has no valid HTTP endpoint configured.`,
          checkedAt,
        };
      }

      const apiKeyName = config.apiKeyEnv?.trim();
      const apiKey = resolveApiKey(apiKeyName, opts.env);
      if (apiKeyName && !apiKey) {
        return {
          id: config.id,
          installed: true,
          signedIn: false,
          proven: false,
          transportState: "signed_out",
          version: "1.0.0",
          minVersion: "1.0.0",
          detail: `${config.label} requires environment variable ${apiKeyName}.`,
          checkedAt,
        };
      }

      const base = parsedUrl.toString().replace(/\/+$/, "");
      const headers: Record<string, string> = { accept: "application/json" };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      try {
        const res = await runHttpCall(opts.egressPolicy, egress, () =>
          fetchFn(`${base}/models`, { method: "GET", headers, redirect: "error", signal: detectOpts?.signal }),
        );
        res.body?.cancel().catch(() => {});
        if (res.status === 401 || res.status === 403) {
          return {
            id: config.id,
            installed: true,
            signedIn: false,
            proven: false,
            transportState: "signed_out",
            version: "1.0.0",
            minVersion: "1.0.0",
            detail: `${config.label} rejected credentials (HTTP ${res.status}).`,
            checkedAt,
          };
        }
        if (res.ok || res.status === 404 || res.status === 405) {
          return {
            id: config.id,
            installed: true,
            signedIn: true,
            proven: false,
            transportState: "ready",
            version: "1.0.0",
            minVersion: "1.0.0",
            detail: `${config.label} endpoint ready (${parsedUrl.host}).`,
            checkedAt,
          };
        }
        return {
          id: config.id,
          installed: true,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: "1.0.0",
          minVersion: "1.0.0",
          detail: `${config.label} probe failed (HTTP ${res.status}).`,
          checkedAt,
        };
      } catch (err: unknown) {
        const msg = sanitizeFetchError(err, "Endpoint unreachable.");
        return {
          id: config.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: null,
          minVersion: "1.0.0",
          detail: `${config.label} probe failed: ${msg}`,
          checkedAt,
        };
      }
    },

    async models(): Promise<ConnectorModel[]> {
      return normalizedModels(config);
    },

    async *stream(request, streamOpts): AsyncIterable<ConnectorEvent> {
      const check = validateAttachmentsForAdapter(this, request.attachments);
      if (!check.ok) {
        yield { type: "error", error: check.error };
        return;
      }

      const parsedUrl = parseEndpointUrl(config.endpoint, { disallowQueryOrHash: true });
      if (!parsedUrl) {
        yield {
          type: "error",
          error: {
            code: "invalid_endpoint",
            cause: `${config.label} has no valid HTTP endpoint.`,
            fix: "Configure a valid http:// or https:// endpoint URL.",
            action: "check_connector",
            retryable: false,
          },
        };
        return;
      }

      const apiKeyName = config.apiKeyEnv?.trim();
      const apiKey = resolveApiKey(apiKeyName, opts.env);
      if (apiKeyName && !apiKey) {
        yield {
          type: "error",
          error: {
            code: "missing_api_key",
            cause: `${config.label} requires environment variable ${apiKeyName}.`,
            fix: `Export ${apiKeyName} and retry.`,
            action: "reauth",
            retryable: false,
          },
        };
        return;
      }

      const base = parsedUrl.toString().replace(/\/+$/, "");
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "text/event-stream, application/json",
      };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      let res: Response;
      try {
        res = await runHttpCall(opts.egressPolicy, egress, () =>
          fetchFn(`${base}/chat/completions`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              model: request.model,
              messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
              stream: true,
            }),
            redirect: "error",
            signal: streamOpts?.signal,
          }),
        );
      } catch (err: unknown) {
        if (streamOpts?.signal?.aborted) return;
        const isDenied = err instanceof EgressDeniedError;
        yield {
          type: "error",
          error: {
            code: isDenied ? "egress_denied" : "connector_transport_error",
            cause: sanitizeFetchError(err, "Endpoint unreachable."),
            fix: isDenied
              ? `Allow '${egress.host}' (${egress.trigger}) in Egress settings.`
              : `Check ${config.label} endpoint connectivity and retry.`,
            action: "check_connector",
            retryable: true,
          },
        };
        return;
      }

      if (!res.ok) {
        const isAuth = res.status === 401 || res.status === 403;
        yield {
          type: "error",
          error: {
            code: isAuth ? "auth_failed" : "http_error",
            cause: `${config.label} returned HTTP ${res.status}.`,
            fix: isAuth
              ? `Verify ${apiKeyName ?? "API credentials"} for ${config.label}.`
              : `Check ${config.label} status and retry.`,
            action: isAuth ? "reauth" : "retry",
            retryable: !isAuth,
          },
        };
        return;
      }

      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      if (ct.includes("text/event-stream") && res.body) {
        let sawDone = false;
        try {
          for await (const data of readSseDataLines(res.body, streamOpts?.signal)) {
            if (streamOpts?.signal?.aborted) return;
            if (!data) continue;
            if (data === "[DONE]") {
              sawDone = true;
              yield { type: "done" };
              break;
            }
            let chunk: Record<string, unknown>;
            try {
              chunk = JSON.parse(data) as Record<string, unknown>;
            } catch {
              continue;
            }
            const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
            const first = choices[0] as Record<string, unknown> | undefined;
            const delta = first?.delta as Record<string, unknown> | undefined;
            if (typeof delta?.reasoning_content === "string" && delta.reasoning_content) {
              yield { type: "thinking", text: delta.reasoning_content };
            } else if (typeof delta?.thinking === "string" && delta.thinking) {
              yield { type: "thinking", text: delta.thinking };
            }
            if (typeof delta?.content === "string" && delta.content) {
              yield { type: "delta", text: delta.content };
            }
            const usage = chunk.usage as Record<string, unknown> | undefined;
            if (usage && typeof usage === "object") {
              const inputTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0;
              const outputTokens = typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0;
              if (inputTokens > 0 || outputTokens > 0) {
                yield { type: "usage", inputTokens, outputTokens };
              }
            }
          }
          if (!sawDone && !streamOpts?.signal?.aborted) {
            yield { type: "done" };
          }
        } catch (err: unknown) {
          if (streamOpts?.signal?.aborted) return;
          yield {
            type: "error",
            error: {
              code: "stream_error",
              cause: err instanceof Error ? err.message : String(err),
              fix: `Retry or check ${config.label} stream output.`,
              action: "retry",
              retryable: true,
            },
          };
        }
        return;
      }

      // Standard non-streaming JSON response
      try {
        const payload = (await res.json()) as Record<string, unknown>;
        const choices = Array.isArray(payload.choices) ? payload.choices : [];
        const first = choices[0] as Record<string, unknown> | undefined;
        const message = first?.message as Record<string, unknown> | undefined;
        if (typeof message?.reasoning_content === "string" && message.reasoning_content) {
          yield { type: "thinking", text: message.reasoning_content };
        }
        if (typeof message?.content === "string" && message.content) {
          yield { type: "delta", text: message.content };
        }
        const usage = payload.usage as Record<string, unknown> | undefined;
        if (usage && typeof usage === "object") {
          const inputTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0;
          const outputTokens = typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0;
          if (inputTokens > 0 || outputTokens > 0) {
            yield { type: "usage", inputTokens, outputTokens };
          }
        }
        yield { type: "done" };
      } catch (err: unknown) {
        yield {
          type: "error",
          error: {
            code: "invalid_response",
            cause: `${config.label} returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
            fix: `Verify ${config.label} implements OpenAI /chat/completions.`,
            action: "check_connector",
            retryable: false,
          },
        };
      }
    },
  };
}

export function createGenericCliAdapter(
  config: CustomConnectorConfig,
  opts: AdapterFactoryOptions = {},
): ConnectorAdapter {
  const runner = opts.runner ?? createBunCliRunner();
  const clock = opts.clock ?? (() => new Date());
  const binary = (opts.binary ?? config.binary ?? "").trim();
  const argsTemplate = config.args ?? [];
  const crew = buildCrewInfo(config);
  const capabilities: ConnectorCapabilities = {
    streaming: true,
    tools: false,
    thinking: false,
    attachments: ["text/*", "application/json"],
  };
  const egress: ConnectorEgressTarget = { host: "127.0.0.1", trigger: `connector:${config.id}` };

  return {
    id: config.id,
    label: config.label,
    protocol: "cli",
    scope: config.scope,
    minVersion: "0.0.0",
    capabilities,
    crew,
    egress,

    async detect(detectOpts): Promise<ConnectorHealth> {
      const checkedAt = clock().toISOString();
      if (!binary) {
        return {
          id: config.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "not_installed",
          version: null,
          minVersion: "0.0.0",
          detail: `${config.label} has no CLI binary configured.`,
          checkedAt,
        };
      }
      const verRes = await runner.exec(binary, ["--version"], detectOpts);
      if (verRes.notFound || verRes.exitCode === 127) {
        return {
          id: config.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "not_installed",
          version: null,
          minVersion: "0.0.0",
          detail: `${binary} is not installed or not in PATH.`,
          checkedAt,
        };
      }
      if (verRes.exitCode !== 0) {
        return {
          id: config.id,
          installed: true,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: null,
          minVersion: "0.0.0",
          detail: verRes.stderr.trim() || `${binary} exited with code ${verRes.exitCode}.`,
          checkedAt,
        };
      }
      const parsed = parseSemver(verRes.stdout) ?? parseSemver(verRes.stderr);
      const version = parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : "1.0.0";
      return {
        id: config.id,
        installed: true,
        signedIn: true,
        proven: false,
        transportState: "ready",
        version,
        minVersion: "0.0.0",
        detail: `${config.label} (${binary}) ready.`,
        checkedAt,
      };
    },

    async models(): Promise<ConnectorModel[]> {
      return normalizedModels(config);
    },

    async *stream(request, streamOpts): AsyncIterable<ConnectorEvent> {
      const check = validateAttachmentsForAdapter(this, request.attachments);
      if (!check.ok) {
        yield { type: "error", error: check.error };
        return;
      }
      if (!binary) {
        yield {
          type: "error",
          error: {
            code: "missing_binary",
            cause: `${config.label} has no CLI binary configured.`,
            fix: "Configure the CLI binary path and retry.",
            action: "check_connector",
            retryable: false,
          },
        };
        return;
      }
      const lastUser = [...request.messages].reverse().find((m) => m.role === "user")?.content ?? "";
      const templateVars: Record<string, string> = {
        model: request.model,
        sessionId: request.sessionId,
        turnId: request.turnId,
        prompt: lastUser,
        room: request.room,
      };
      const args = argsTemplate.map((arg) =>
        arg.replace(/\{\{(model|prompt|sessionId|turnId|room)\}\}/g, (_, key: string) => templateVars[key] ?? ""),
      );
      let sawDone = false;
      try {
        for await (const line of runner.streamLines(binary, args, { signal: streamOpts?.signal, stdin: lastUser })) {
          if (streamOpts?.signal?.aborted) return;
          const ev = parseGenericJsonEvent(line) ?? ({ type: "delta", text: line } satisfies ConnectorEvent);
          if (ev.type === "done") sawDone = true;
          yield ev;
        }
        if (!sawDone && !streamOpts?.signal?.aborted) {
          yield { type: "done" };
        }
      } catch (err: unknown) {
        if (streamOpts?.signal?.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        yield {
          type: "error",
          error: {
            code: "connector_transport_error",
            cause: `${config.label} failed: ${message}`,
            fix: `Check ${binary} installation and arguments, then retry.`,
            action: "check_connector",
            retryable: true,
          },
        };
      }
    },
  };
}

export function createWebhookAdapter(
  config: CustomConnectorConfig,
  opts: HttpAdapterOptions = {},
): ConnectorAdapter {
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const clock = opts.clock ?? (() => new Date());
  const egress = extractEgressTarget(config);
  const crew = buildCrewInfo(config);
  const capabilities: ConnectorCapabilities = {
    streaming: true,
    tools: false,
    thinking: false,
    attachments: ["text/*", "application/json"],
  };

  return {
    id: config.id,
    label: config.label,
    protocol: "http",
    scope: config.scope,
    minVersion: "1.0.0",
    capabilities,
    crew,
    egress,

    async detect(detectOpts): Promise<ConnectorHealth> {
      const checkedAt = clock().toISOString();
      const parsedUrl = parseEndpointUrl(config.endpoint);
      if (!parsedUrl) {
        return {
          id: config.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: null,
          minVersion: "1.0.0",
          detail: `${config.label} has no valid webhook URL configured.`,
          checkedAt,
        };
      }
      const apiKeyName = config.apiKeyEnv?.trim();
      const apiKey = resolveApiKey(apiKeyName, opts.env);
      if (apiKeyName && !apiKey) {
        return {
          id: config.id,
          installed: true,
          signedIn: false,
          proven: false,
          transportState: "signed_out",
          version: "1.0.0",
          minVersion: "1.0.0",
          detail: `${config.label} requires environment variable ${apiKeyName}.`,
          checkedAt,
        };
      }
      const headers: Record<string, string> = {};
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      try {
        const res = await runHttpCall(opts.egressPolicy, egress, () =>
          fetchFn(parsedUrl.toString(), { method: "HEAD", headers, redirect: "error", signal: detectOpts?.signal }),
        );
        res.body?.cancel().catch(() => {});
        if (res.status === 401 || res.status === 403) {
          return {
            id: config.id,
            installed: true,
            signedIn: false,
            proven: false,
            transportState: "signed_out",
            version: "1.0.0",
            minVersion: "1.0.0",
            detail: `${config.label} rejected credentials (HTTP ${res.status}).`,
            checkedAt,
          };
        }
        if (res.status < 500) {
          return {
            id: config.id,
            installed: true,
            signedIn: true,
            proven: false,
            transportState: "ready",
            version: "1.0.0",
            minVersion: "1.0.0",
            detail: `${config.label} webhook reachable (${parsedUrl.host}).`,
            checkedAt,
          };
        }
        return {
          id: config.id,
          installed: true,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: "1.0.0",
          minVersion: "1.0.0",
          detail: `${config.label} webhook returned HTTP ${res.status}.`,
          checkedAt,
        };
      } catch (err: unknown) {
        const msg = sanitizeFetchError(err, "Webhook unreachable.");
        return {
          id: config.id,
          installed: false,
          signedIn: false,
          proven: false,
          transportState: "error",
          version: null,
          minVersion: "1.0.0",
          detail: `${config.label} probe failed: ${msg}`,
          checkedAt,
        };
      }
    },

    async models(): Promise<ConnectorModel[]> {
      return normalizedModels(config);
    },

    async *stream(request, streamOpts): AsyncIterable<ConnectorEvent> {
      const check = validateAttachmentsForAdapter(this, request.attachments);
      if (!check.ok) {
        yield { type: "error", error: check.error };
        return;
      }
      const parsedUrl = parseEndpointUrl(config.endpoint);
      if (!parsedUrl) {
        yield {
          type: "error",
          error: {
            code: "invalid_endpoint",
            cause: `${config.label} has no valid webhook URL.`,
            fix: "Configure a valid http:// or https:// webhook URL.",
            action: "check_connector",
            retryable: false,
          },
        };
        return;
      }
      const apiKeyName = config.apiKeyEnv?.trim();
      const apiKey = resolveApiKey(apiKeyName, opts.env);
      if (apiKeyName && !apiKey) {
        yield {
          type: "error",
          error: {
            code: "missing_api_key",
            cause: `${config.label} requires environment variable ${apiKeyName}.`,
            fix: `Export ${apiKeyName} and retry.`,
            action: "reauth",
            retryable: false,
          },
        };
        return;
      }

      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "text/event-stream, application/json",
      };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      let res: Response;
      try {
        res = await runHttpCall(opts.egressPolicy, egress, () =>
          fetchFn(parsedUrl.toString(), {
            method: "POST",
            headers,
            body: JSON.stringify({
              sessionId: request.sessionId,
              turnId: request.turnId,
              model: request.model,
              messages: request.messages,
              room: request.room,
            }),
            redirect: "error",
            signal: streamOpts?.signal,
          }),
        );
      } catch (err: unknown) {
        if (streamOpts?.signal?.aborted) return;
        const isDenied = err instanceof EgressDeniedError;
        yield {
          type: "error",
          error: {
            code: isDenied ? "egress_denied" : "connector_transport_error",
            cause: sanitizeFetchError(err, "Webhook unreachable."),
            fix: isDenied
              ? `Allow '${egress.host}' (${egress.trigger}) in Egress settings.`
              : `Check ${config.label} webhook server and retry.`,
            action: "check_connector",
            retryable: true,
          },
        };
        return;
      }

      if (!res.ok) {
        const isAuth = res.status === 401 || res.status === 403;
        yield {
          type: "error",
          error: {
            code: isAuth ? "auth_failed" : "http_error",
            cause: `${config.label} webhook returned HTTP ${res.status}.`,
            fix: isAuth
              ? `Verify ${apiKeyName ?? "webhook credentials"} for ${config.label}.`
              : `Check ${config.label} webhook server logs and retry.`,
            action: isAuth ? "reauth" : "retry",
            retryable: !isAuth,
          },
        };
        return;
      }

      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      if (ct.includes("text/event-stream") && res.body) {
        let sawDone = false;
        try {
          for await (const data of readSseDataLines(res.body, streamOpts?.signal)) {
            if (streamOpts?.signal?.aborted) return;
            if (!data) continue;
            if (data === "[DONE]") {
              sawDone = true;
              yield { type: "done" };
              break;
            }
            const parsedEv = parseGenericJsonEvent(data);
            if (parsedEv) {
              if (parsedEv.type === "done") sawDone = true;
              yield parsedEv;
              continue;
            }
            try {
              const obj = JSON.parse(data) as Record<string, unknown>;
              const text =
                typeof obj.reply === "string"
                  ? obj.reply
                  : typeof obj.content === "string"
                    ? obj.content
                    : typeof obj.text === "string"
                      ? obj.text
                      : typeof obj.delta === "string"
                        ? obj.delta
                        : null;
              if (text) yield { type: "delta", text };
            } catch {
              yield { type: "delta", text: data };
            }
          }
          if (!sawDone && !streamOpts?.signal?.aborted) {
            yield { type: "done" };
          }
        } catch (err: unknown) {
          if (streamOpts?.signal?.aborted) return;
          yield {
            type: "error",
            error: {
              code: "stream_error",
              cause: err instanceof Error ? err.message : String(err),
              fix: `Retry or inspect ${config.label} webhook stream.`,
              action: "retry",
              retryable: true,
            },
          };
        }
        return;
      }

      try {
        const obj = (await res.json()) as Record<string, unknown>;
        if (typeof obj.thinking === "string" && obj.thinking) {
          yield { type: "thinking", text: obj.thinking };
        }
        const text =
          typeof obj.reply === "string"
            ? obj.reply
            : typeof obj.content === "string"
              ? obj.content
              : typeof obj.text === "string"
                ? obj.text
                : null;
        if (text) {
          yield { type: "delta", text };
        }
        if (obj.usage && typeof obj.usage === "object") {
          const u = obj.usage as Record<string, unknown>;
          const inputTokens = typeof u.inputTokens === "number" ? u.inputTokens : typeof u.prompt_tokens === "number" ? u.prompt_tokens : 0;
          const outputTokens = typeof u.outputTokens === "number" ? u.outputTokens : typeof u.completion_tokens === "number" ? u.completion_tokens : 0;
          if (inputTokens > 0 || outputTokens > 0) {
            yield { type: "usage", inputTokens, outputTokens };
          }
        }
        yield { type: "done" };
      } catch (err: unknown) {
        yield {
          type: "error",
          error: {
            code: "invalid_response",
            cause: `${config.label} webhook returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
            fix: "Return JSON { reply | content | text } or text/event-stream from the webhook.",
            action: "check_connector",
            retryable: false,
          },
        };
      }
    },
  };
}

export function createCustomConnectorAdapter(
  config: CustomConnectorConfig,
  opts: AdapterFactoryOptions & HttpAdapterOptions = {},
): ConnectorAdapter {
  switch (config.kind) {
    case "openai-http":
      return createOpenAiHttpAdapter(config, opts);
    case "generic-cli":
      return createGenericCliAdapter(config, opts);
    case "webhook":
      return createWebhookAdapter(config, opts);
  }
}
