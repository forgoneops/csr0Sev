import { access, constants } from "node:fs/promises";
import { delimiter, join } from "node:path";

export type SetupMode = "local" | "vps" | "offline";
export type BinaryStatus = "available" | "missing";

export interface SetupBinary {
  name: "hermes" | "claude" | "codex" | "agy" | "ollama" | "opencode" | "openbot";
  path: string | null;
  status: BinaryStatus;
  scope: "local" | "cloud";
}

export interface SetupDetection {
  mode: SetupMode;
  platform: string;
  architecture: string;
  desktop: boolean;
  binaries: SetupBinary[];
  models: Array<{ id: string; label: string; provider: string; local: boolean; available: boolean; binary: string }>;
  recommendedConnector: string | null;
  recommendedModel: string | null;
  network: "offline" | "unknown";
}

export interface DetectSetupOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform | string;
  architecture?: string;
  path?: string;
}

const CLI_DEFINITIONS = [
  { name: "hermes" as const, scope: "local" as const },
  { name: "claude" as const, scope: "cloud" as const },
  { name: "codex" as const, scope: "cloud" as const },
  { name: "agy" as const, scope: "cloud" as const },
  { name: "ollama" as const, scope: "local" as const },
  { name: "opencode" as const, scope: "local" as const },
  { name: "openbot" as const, scope: "local" as const },
];

async function findExecutable(name: string, searchPath: string): Promise<string | null> {
  for (const dir of searchPath.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

/** Detect only from local environment and PATH. It never runs a connector or probes the network. */
export async function detectSetup(options: DetectSetupOptions = {}): Promise<SetupDetection> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const architecture = options.architecture ?? process.arch;
  const desktop = Boolean(env.DISPLAY || env.WAYLAND_DISPLAY || env.MACOS_GUI_SESSION === "1");
  const mode: SetupMode = env.CAESAR_OFFLINE === "1" ? "offline" : platform === "linux" && !desktop ? "vps" : "local";
  const searchPath = options.path ?? env.PATH ?? "";
  const binaries = await Promise.all(CLI_DEFINITIONS.map(async ({ name, scope }) => {
    const path = await findExecutable(name, searchPath);
    return { name, scope, path, status: path ? "available" as const : "missing" as const };
  }));

  const modelCatalog = [
    { id: "hermes-caesar", label: "Hermes Caesar", provider: "Hermes", local: true, binary: "hermes" },
    { id: "hermes-fast", label: "Hermes Fast", provider: "Hermes", local: true, binary: "hermes" },
    { id: "claude-sonnet-4", label: "Claude Sonnet 4", provider: "Anthropic", local: false, binary: "claude" },
    { id: "claude-opus-4", label: "Claude Opus 4", provider: "Anthropic", local: false, binary: "claude" },
    { id: "claude-haiku-4", label: "Claude Haiku 4", provider: "Anthropic", local: false, binary: "claude" },
    { id: "gpt-5-codex", label: "GPT-5 Codex", provider: "OpenAI", local: false, binary: "codex" },
    { id: "gpt-5-codex-mini", label: "GPT-5 Codex Mini", provider: "OpenAI", local: false, binary: "codex" },
    { id: "agy-default", label: "Agy Default", provider: "Antigravity", local: false, binary: "agy" },
    { id: "agy-pro", label: "Agy Pro", provider: "Antigravity", local: false, binary: "agy" },
    { id: "llama3.3", label: "Llama 3.3", provider: "Ollama", local: true, binary: "ollama" },
    { id: "opencode-default", label: "OpenCode Default", provider: "OpenCode", local: true, binary: "opencode" },
    { id: "openbot-default", label: "OpenBot Default", provider: "OpenBot", local: true, binary: "openbot" },
  ];
  const available = new Set(binaries.filter((binary) => binary.status === "available").map((binary) => binary.name));
  const models = modelCatalog.map((model) => ({ ...model, available: available.has(model.binary as SetupBinary["name"]) }));
  const preferredBinary = mode === "offline" ? "hermes" : mode === "vps" ? "codex" : "hermes";
  const recommended =
    models.find((model) => model.binary === preferredBinary && model.available) ??
    models.find((model) => model.available);

  return {
    mode,
    platform,
    architecture,
    desktop,
    binaries,
    models,
    recommendedConnector: recommended?.binary ?? null,
    recommendedModel: recommended?.id ?? null,
    network: mode === "offline" ? "offline" : "unknown",
  };
}
