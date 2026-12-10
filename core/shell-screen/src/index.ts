import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { caesarDataDir } from "../../platform/src/index.ts";
import { BUILTIN_SKILLS } from "./builtin-skills.generated.ts";
import { dirname, join, resolve } from "node:path";
import { createWorkspaceServer } from "../../workspace-state/src/index.ts";
import { caesarState } from "../../workspaces/src/index.ts";
import { ConnectorRegistry, McpServerRegistry, type ConnectorAdapter, type McpServerInput, type McpServerPatch } from "../../connectors/src/index.ts";
import { DiffReviewService, createDiffReviewApi } from "../../diff-review/src/index.ts";
import { ChatRuntime, ChatStore, createChatApiHandler } from "../../chat/src/index.ts";
import { SecretsService, type CommandRunner } from "../../secrets/src/index.ts";
import { EgressPolicyStore, createEgressPolicyApi } from "../../egress/src/index.ts";
import { BrainVault, BrainGuard, BrainSync, BrainCurator, createBrainApi } from "../../brain/src/index.ts";
import type { UpdaterService } from "../../updater/src/updater.ts";
import { createUpdaterApi } from "./updater-api.ts";
import { createSetupApi, runDoctor } from "../../setup/src/index.ts";
import {
  AutomationScheduler,
  CaesarToolRegistry,
  MemoryConsolidator,
  SkillVault,
  loadSkillIndex,
  registerBuiltinSkills,
  SwarmDispatcher,
  VerificationGate,
  createBuiltinCaesarTools,
  createHarnessApi,
} from "../../harness/src/index.ts";
import { ModuleHost, SubprocessModuleSandboxRunner, registerBuiltinSlice6Modules, registerBuiltinSlice7Modules, registerBuiltinSlice8Modules } from "../../modules/src/index.ts";
import { BoardStore, type BoardOrderRunner } from "../../../modules/caesar-board/src/index.ts";
import { CrewStore } from "../../../modules/caesar-crew/src/index.ts";
import { TerminalManager } from "../../../modules/caesar-terminal/src/index.ts";
import { ConnectedDeviceRegistry, createDeviceApi } from "../../../modules/caesar-devices/src/index.ts";
import { BusinessStore, OmarchyBridge, SkillsManager } from "../../../modules/caesar-business/src/index.ts";
import {
  ActivityMemoryStore,
  ClipboardHistoryStore,
  ComputerUseController,
  ScribeEngine,
  UniversalSearchIndex,
  type BrowserUseDriver,
  type CuaDriver,
  type DesktopCaptureDriver,
  type ScribeModelDriver,
} from "../../../modules/caesar-desktop/src/index.ts";
import {
  AiActivityLog,
  LicenseComplianceRegistry,
  LocalEngineRegistry,
  type EngineRuntimeDriver,
} from "../../../modules/caesar-engines/src/index.ts";
import {
  DEFAULT_SETTINGS as DEFAULT_VOICE_SETTINGS,
  VoiceService,
  type Drivers as VoiceDrivers,
} from "../../../modules/caesar-voice/src/index.ts";
import {
  DEFAULT_SETTINGS as DEFAULT_MEDIA_SETTINGS,
  RenderQueue,
  type ArtifactVerifier,
  type MediaSettings,
  type QueueState,
  type RenderExecutor,
} from "../../../modules/caesar-media/src/index.ts";
import {
  createCaesarIntegrations,
  type CredentialStore as IntegrationsCredentialStore,
  type MailCalendarProvider,
  type ProviderId,
} from "../../../modules/caesar-integrations/src/index.ts";
import { createSlice6Api } from "./slice6-api.ts";
import { createSlice7Api } from "./slice7-api.ts";
import { createSlice8Api } from "./slice8-api.ts";
import {
  OperationsHub,
  SpendTracker,
  createOperationsApi,
  type CrewStatusItem,
  type WaitingItem,
  type WorkItem,
  type WorkItemStatus,
} from "../../operations/src/index.ts";
import type { Mission } from "../../../modules/caesar-missions/src/index.ts";

export type RegistryEntry = {
  id: string; kind: "widget" | "app"; title: { en: string; pl: string };
  aliases: string[]; description: { en: string; pl: string }; group: string; base: boolean;
};

import sampleRegistryData from "./registry.json" with { type: "json" };

export const sampleRegistry: RegistryEntry[] = sampleRegistryData as RegistryEntry[];

const root = resolve(import.meta.dir, "..");
const mime: Record<string, string> = { ".html": "text/html; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".webp": "image/webp" };
const files: Record<string, string> = {
  "/": "index.html",
  "/index.html": "index.html",
  "/manifest.webmanifest": "manifest.webmanifest",
  "/sw.js": "sw.js",
  "/src/style.css": "src/style.css",
  "/src/client.js": "src/client.ts",
  "/src/chat-ui.js": "src/chat-ui.ts",
  "/src/tabularium.js": "src/tabularium.ts",
  "/src/tabularium.css": "src/tabularium.css",
  "/src/updater-ui.js": "src/updater-ui.ts",
  "/src/updater.css": "src/updater.css",
  "/src/slice6-ui.js": "src/slice6-ui.ts",
  "/src/slice6.css": "src/slice6.css",
  "/src/theme-ui.js": "src/theme-ui.ts",
  "/src/command-palette.js": "src/command-palette.ts",
  "/src/operator-ui.js": "src/operator-ui.ts",
  "/src/operations-ui.js": "src/operations-ui.ts",
  "/src/caesar-widgets.js": "src/caesar-widgets.ts",
  "/src/chibi-caesar.js": "src/chibi-caesar.ts",
  "/src/mobile-pwa.js": "src/mobile-pwa.ts",
  "/themes/neo-roma/theme.css": "../../themes/neo-roma/theme.css",
  "/themes/neutral/theme.css": "../../themes/neutral/theme.css",
  ...Object.fromEntries(["archive","command","forge","system","warroom"].map(name => [`/themes/neo-roma/art/banner-${name}.webp`, `../../themes/neo-roma/art/banner-${name}.webp`])),
  "/themes/neo-roma/art/bg-a.webp": "../../themes/neo-roma/art/bg-a.webp",
  "/themes/neo-roma/art/bg-b.webp": "../../themes/neo-roma/art/bg-b.webp",
  "/themes/neo-roma/art/chibi-caesar.webp": "../../themes/neo-roma/art/chibi-caesar.webp",
  "/src/registry.json": "src/registry.json",
  ...Object.fromEntries(["workspace","add","rename","delete","edit","done","desktop","tablet","phone","reset","search","earlier","later","move","resize","suggestion","warning","error","retry","close","more","caesar-emblem"].map(name => ["/icons/"+name+".svg","icons/"+name+".svg"])),
};

export type ShellServerOptions = {
  stateFile?: string;
  chatStateFile?: string;
  connectorsConfigFile?: string;
  routingFile?: string;
  /** On-disk skill index.json, loaded after the bundled skills. */
  skillIndexFile?: string;
  egressPolicyFile?: string;
  secretsFile?: string;
  setupStateFile?: string;
  skillsDir?: string;
  omarchyConfigRoot?: string;
  docsRoot?: string;
  diffWorkspaceRoot?: string;
  boardRunner?: BoardOrderRunner;
  desktopCaptureDriver?: DesktopCaptureDriver;
  desktopScribeDriver?: ScribeModelDriver;
  cuaDriver?: CuaDriver;
  cuaBrowserDriver?: BrowserUseDriver;
  localEngineDrivers?: EngineRuntimeDriver[];
  voiceDrivers?: VoiceDrivers;
  mediaSettings?: MediaSettings;
  mediaExecutors?: RenderExecutor[];
  mediaVerifier?: ArtifactVerifier;
  integrationsCredentials?: IntegrationsCredentialStore;
  integrationsProviders?: Record<ProviderId, MailCalendarProvider>;
  brainDir?: string;
  updater?: UpdaterService;
  secretsKeyring?: boolean;
  secretsRunner?: CommandRunner;
  connectors?: ConnectorAdapter[];
  host?: string;
  port?: number;
  allowRemote?: boolean;
  authorize?: import("../../workspace-state/src/index.ts").ServerOptions["authorize"];
  io?: import("../../workspace-state/src/index.ts").ServerOptions["io"];
  clock?: () => Date;
};

export async function createShellServer(
  options: ShellServerOptions = {},
  embeddedFiles?: Readonly<Record<string, string>>,
) {
  const defaultDataDir = options.stateFile
    ? dirname(resolve(options.stateFile))
    : resolve(caesarDataDir());
  const chatStateFile = options.chatStateFile ?? join(defaultDataDir, "chat-state.json");
  const connectorsConfigFile = options.connectorsConfigFile ?? join(defaultDataDir, "connectors.json");
  const routingFile = options.routingFile ?? join(defaultDataDir, "routing.json");
  const egressPolicyFile = options.egressPolicyFile ?? join(defaultDataDir, "egress-policy.json");
  const secretsFile = options.secretsFile ?? join(defaultDataDir, "secrets.json");

  const secrets = new SecretsService({
    filePath: secretsFile,
    keyring: options.secretsKeyring,
    runner: options.secretsRunner,
  });
  await secrets.init();

  const egressPolicy = new EgressPolicyStore({
    filePath: egressPolicyFile,
    clock: options.clock,
  });
  await egressPolicy.load();

  const registry = new ConnectorRegistry({
    adapters: options.connectors,
    configFile: connectorsConfigFile,
    routing: { filePath: routingFile },
    egressPolicy,
    clock: options.clock,
  });
  const chatStore = new ChatStore({ filePath: chatStateFile, clock: options.clock });
  const chatRuntime = new ChatRuntime({ store: chatStore, connectors: registry, egressPolicy, clock: options.clock });
  await chatRuntime.init();
  for (const adapter of registry.listAdapters()) {
    if (adapter.egress?.host && adapter.egress?.trigger) {
      await egressPolicy.registerTarget(adapter.egress.host, adapter.egress.trigger);
    }
  }
  const isOwnerRequest = (request: Request): boolean => {
    if (request.headers.get("x-caesar-agent")?.trim()) return false;
    const roleHeader = request.headers.get("x-caesar-role")?.trim().toLowerCase();
    const auth = request.headers.get("authorization")?.trim().toLowerCase() ?? "";
    if (roleHeader && roleHeader !== "owner") return false;
    return !auth.startsWith("bearer agent-") && !auth.startsWith("agent ");
  };

  const chatApi = createChatApiHandler(chatRuntime, { authorize: isOwnerRequest });

  const brainVault = new BrainVault({ root: options.brainDir ?? join(defaultDataDir, "brain"), clock: options.clock });
  const brainGuard = new BrainGuard(brainVault, options.clock);
  const brainSync = new BrainSync(brainVault, options.clock);
  const brainCurator = new BrainCurator(brainVault, brainGuard, options.clock);
  const brainApi = createBrainApi({ vault: brainVault, guard: brainGuard, sync: brainSync, curator: brainCurator });

  const egressApi = createEgressPolicyApi(egressPolicy, { authorize: isOwnerRequest });
  const updaterApi = createUpdaterApi(options.updater, isOwnerRequest);
  const moduleHost = new ModuleHost({ stateFile: join(defaultDataDir, "modules-state.json"), clock: options.clock });
  await registerBuiltinSlice6Modules(moduleHost);
  await registerBuiltinSlice7Modules(moduleHost);
  await registerBuiltinSlice8Modules(moduleHost);
  const defaultConnectorId = () => registry.getPrimaryConnectorId() ?? "primary";
  const boardStore = new BoardStore({
    filePath: join(defaultDataDir, "board-state.json"),
    clock: options.clock,
    runner: options.boardRunner,
    defaultConnectorId,
  });
  const crewStore = new CrewStore({
    filePath: join(defaultDataDir, "crew-state.json"),
    clock: options.clock,
    defaultConnectorId,
  });
  const terminalManager = new TerminalManager({ filePath: join(defaultDataDir, "terminal-state.json"), clock: options.clock });
  const deviceRegistry = new ConnectedDeviceRegistry({ filePath: join(defaultDataDir, "devices.json"), clock: options.clock });
  const deviceApi = createDeviceApi(deviceRegistry, { authorizeOwner: isOwnerRequest });
  const businessStore = new BusinessStore({ filePath: join(defaultDataDir, "business-state.json"), clock: options.clock });
  const skillsManager = new SkillsManager({ skillsDir: options.skillsDir ?? join(defaultDataDir, "skills") });
  const omarchyBridge = new OmarchyBridge({ configRoot: options.omarchyConfigRoot ?? join(defaultDataDir, "omarchy-config") });
  const slice6Api = createSlice6Api({
    modules: moduleHost,
    board: boardStore,
    crew: crewStore,
    terminal: terminalManager,
    connectors: registry,
    clock: options.clock,
    authorize: isOwnerRequest,
  });
  const slice7Api = createSlice7Api({
    modules: moduleHost,
    board: boardStore,
    business: businessStore,
    skills: skillsManager,
    omarchy: omarchyBridge,
    connectors: registry,
    missionsFile: join(defaultDataDir, "missions-state.json"),
    docsRoot: options.docsRoot ?? join(defaultDataDir, "docs"),
    clock: options.clock,
    authorize: isOwnerRequest,
  });
  const desktopMemory = new ActivityMemoryStore({
    filePath: join(defaultDataDir, "desktop-memory.json"),
    clock: options.clock,
    captureDriver: options.desktopCaptureDriver,
  });
  const desktopScribe = new ScribeEngine({ modelDriver: options.desktopScribeDriver });
  const desktopClipboard = new ClipboardHistoryStore({
    filePath: join(defaultDataDir, "desktop-clipboard.json"),
    clock: options.clock,
  });
  const desktopSearch = new UniversalSearchIndex();
  const cua = new ComputerUseController({
    driver: options.cuaDriver,
    browserDriver: options.cuaBrowserDriver,
    clock: options.clock,
  });
  const localEngines = new LocalEngineRegistry({ drivers: options.localEngineDrivers });
  const licenseRegistry = new LicenseComplianceRegistry([
    { name: "caesar-shell", kind: "dependency", spdx: "AGPL-3.0-or-later" },
    { name: "bun-runtime", kind: "binary", spdx: "MIT" },
  ]);
  const aiActivityLog = new AiActivityLog({
    filePath: join(defaultDataDir, "engines-activity.json"),
    clock: options.clock,
  });
  const voiceService = new VoiceService(DEFAULT_VOICE_SETTINGS, {
    ...(options.voiceDrivers ?? {}),
    clock: options.clock,
  });
  let mediaQueueMem: QueueState | null = null;
  const mediaQueue = new RenderQueue(
    options.mediaSettings ?? DEFAULT_MEDIA_SETTINGS,
    {
      async load() { return mediaQueueMem; },
      async save(next) { mediaQueueMem = structuredClone(next); },
    },
    options.mediaExecutors ?? [],
    { clock: options.clock, verifier: options.mediaVerifier },
  );
  await mediaQueue.start();
  const integrationTokens = new Map<ProviderId, string>();
  const defaultCreds: IntegrationsCredentialStore = {
    async get(p) { return integrationTokens.get(p) ?? null; },
    async set(p, t) { integrationTokens.set(p, t); },
    async delete(p) { integrationTokens.delete(p); },
  };
  const disconnectedProvider: MailCalendarProvider = {
    async readMail() { throw new Error("not_connected"); },
    async readCalendar() { throw new Error("not_connected"); },
    async sendMail() { throw new Error("not_connected"); },
  };
  const integrations = createCaesarIntegrations({
    credentials: options.integrationsCredentials ?? defaultCreds,
    providers: options.integrationsProviders ?? { google: disconnectedProvider, microsoft: disconnectedProvider },
    now: options.clock,
  });
  const slice8Api = createSlice8Api({
    modules: moduleHost,
    memory: desktopMemory,
    scribe: desktopScribe,
    clipboard: desktopClipboard,
    search: desktopSearch,
    cua,
    engines: localEngines,
    licenses: licenseRegistry,
    activityLog: aiActivityLog,
    voice: voiceService,
    media: mediaQueue,
    integrations,
    authorize: isOwnerRequest,
  });
  const harnessVault = new SkillVault({ readBody: (path) => readFileSync(path, "utf8") });
  harnessVault.register({
    id: "caesar-verification",
    title: "CAESAR Verification Gate",
    group: "security-audit",
    tags: ["verification", "audit", "security", "gates", "tests"],
    trigger: "verify security audit gates",
    risk: "read",
    tokenCost: 220,
    body: "Run typecheck, unit tests, and CAESAR release gates before declaring work complete. Verify evidence before claims.",
    source: "builtin",
  });
  harnessVault.register({
    id: "caesar-ui-craft",
    title: "CAESAR UI Craft",
    group: "ui-design",
    tags: ["ui", "design", "css", "neo-roma", "accessibility", "layout"],
    trigger: "design ui layout theme",
    risk: "write",
    tokenCost: 240,
    body: "Maintain zero border-radius geometry, 44px minimum touch targets, EN/PL parity, and crisp contrast across Neo-Roma and Neutral themes.",
    source: "builtin",
  });
  harnessVault.register({
    id: "caesar-brief",
    title: "CAESAR Operator Brief",
    group: "business",
    tags: ["brief", "daily", "business", "summary", "operator", "status"],
    trigger: "daily operator brief summary",
    risk: "read",
    tokenCost: 180,
    body: "Compile a concise daily operator brief covering active missions, pending approvals, scheduled automations, and workspace changes.",
    source: "builtin",
  });

  registerBuiltinSkills(harnessVault, BUILTIN_SKILLS);
  loadSkillIndex(
    harnessVault,
    options.skillIndexFile ?? join(defaultDataDir, "skill-vault", "index.json"),
  );

  const doctorDeps = {
    dataDir: defaultDataDir,
    registry,
    secrets,
    sandbox: new SubprocessModuleSandboxRunner(),
    ...(options.updater ? { updater: options.updater } : {}),
  };
  const setupApi = createSetupApi({
    stateFile: options.setupStateFile ?? join(defaultDataDir, "setup.json"),
    registry,
    egressPolicy,
    authorize: isOwnerRequest,
    doctor: doctorDeps,
    migration: {
      targets: {
        proposeBrainNote: async (notePathRel, content, source) => {
          const sanitizedNote = notePathRel
            .replace(/^brain\//i, "")
            .split("/")
            .map((seg) => seg.replace(/^\.+/, "") || "item")
            .join("/");
          await brainGuard.createProposal({
            agent: `migration:${source}`,
            note: sanitizedNote,
            content,
          });
        },
        registerSkill: async (entry) => {
          const tokens = entry.title
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((tok) => tok.length >= 2);
          harnessVault.register({
            id: entry.id,
            title: entry.title,
            group: "general",
            tags: Array.from(new Set(["imported", ...tokens])),
            trigger: tokens.slice(0, 5).join(" ") || entry.title.toLowerCase(),
            risk: "read",
            tokenCost: Math.max(50, Math.min(2000, Math.ceil(entry.body.length / 4))),
            body: entry.body,
            source: entry.source,
          });
        },
      },
    },
  });

  const harnessTools = createBuiltinCaesarTools(
    {
      listWorkspaces: () => sampleRegistry.map((item) => ({ id: item.id, kind: item.kind, title: item.title })),
      recallBrain: async ({ query, limit }) => {
        const notes = await brainVault.search(query);
        return typeof limit === "number" ? notes.slice(0, limit) : notes;
      },
      proposeBrain: ({ path, content, sourceAgent }) => brainGuard.propose(sourceAgent, path, content),
      orderBoard: ({ title, detail, assignee }) =>
        boardStore.createOrder(title, assignee ?? defaultConnectorId(), detail ? { detail } : undefined),
      missionStatus: async () => ({ executorConnected: boardStore.hasRunner() }),
      searchQuery: ({ query }) => desktopSearch.search(query),
      runDoctor: () => runDoctor(doctorDeps),
    },
    new CaesarToolRegistry(),
  );
  const harnessVerification = new VerificationGate({ clock: options.clock });
  const harnessConsolidator = new MemoryConsolidator({
    propose: (path, content, sourceAgent) => brainGuard.propose(sourceAgent, path, content),
    clock: options.clock,
  });
  const harnessSwarm = new SwarmDispatcher({
    registry,
    runTask: async ({ task, connectorId }) => {
      const order = await boardStore.createOrder(`[swarm:${task.id}] ${task.title}`, connectorId, {
        prompt: task.prompt,
        ...(task.category ? { category: task.category } : {}),
      });
      return `queued:${order.id}`;
    },
    clock: options.clock,
  });
  const harnessScheduler = new AutomationScheduler({
    filePath: join(defaultDataDir, "harness-jobs.json"),
    connectors: registry,
    clock: options.clock,
  });
  await harnessScheduler.load();
  const harnessApi = createHarnessApi({
    tools: harnessTools,
    verification: harnessVerification,
    consolidator: harnessConsolidator,
    swarm: harnessSwarm,
    vault: harnessVault,
    scheduler: harnessScheduler,
    authorize: isOwnerRequest,
  });

  const mcpServers = new McpServerRegistry({
    filePath: join(defaultDataDir, "mcp-servers.json"),
    egressPolicy,
    clock: options.clock,
  });
  await mcpServers.load();

  const mcpHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  const readMcpJson = async (request: Request): Promise<Record<string, unknown> | null> => {
    const ct = request.headers.get("content-type") ?? "";
    if (!/^application\/json(?:\s*;|\s*$)/i.test(ct)) return null;
    const text = await request.text();
    if (text.length > 64 * 1024) return null;
    try {
      const parsed: unknown = JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };

  const mcpServersApi = async (request: Request): Promise<Response | null> => {
    const pathname = new URL(request.url).pathname;
    if (pathname !== "/api/mcp/servers" && !pathname.startsWith("/api/mcp/servers/")) return null;
    if (!isOwnerRequest(request)) {
      return Response.json({ ok: false, error: "owner_only" }, { status: 403, headers: mcpHeaders });
    }
    const method = request.method.toUpperCase();
    try {
      if (pathname === "/api/mcp/servers") {
        if (method === "GET") {
          return Response.json({ ok: true, servers: mcpServers.list() }, { status: 200, headers: mcpHeaders });
        }
        if (method === "POST") {
          const body = await readMcpJson(request);
          if (!body) {
            return Response.json({ ok: false, error: "invalid_request" }, { status: 400, headers: mcpHeaders });
          }
          const server = await mcpServers.add(body as unknown as McpServerInput);
          return Response.json({ ok: true, server }, { status: 201, headers: mcpHeaders });
        }
        return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405, headers: mcpHeaders });
      }

      const enabledMatch = /^\/api\/mcp\/servers\/([^/]+)\/enabled$/.exec(pathname);
      if (enabledMatch) {
        if (method !== "PUT") {
          return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405, headers: mcpHeaders });
        }
        let id: string;
        try {
          id = decodeURIComponent(enabledMatch[1]!);
        } catch {
          return Response.json({ ok: false, error: "invalid_id" }, { status: 400, headers: mcpHeaders });
        }
        const body = await readMcpJson(request);
        if (!body || typeof body.enabled !== "boolean") {
          return Response.json({ ok: false, error: "invalid_enabled" }, { status: 400, headers: mcpHeaders });
        }
        const server = await mcpServers.setEnabled(id, body.enabled);
        if (!server) {
          return Response.json({ ok: false, error: "not_found" }, { status: 404, headers: mcpHeaders });
        }
        return Response.json({ ok: true, server }, { status: 200, headers: mcpHeaders });
      }

      const itemMatch = /^\/api\/mcp\/servers\/([^/]+)$/.exec(pathname);
      if (itemMatch) {
        let id: string;
        try {
          id = decodeURIComponent(itemMatch[1]!);
        } catch {
          return Response.json({ ok: false, error: "invalid_id" }, { status: 400, headers: mcpHeaders });
        }
        if (method === "PATCH") {
          const body = await readMcpJson(request);
          if (!body) {
            return Response.json({ ok: false, error: "invalid_request" }, { status: 400, headers: mcpHeaders });
          }
          const server = await mcpServers.update(id, body as unknown as McpServerPatch);
          if (!server) {
            return Response.json({ ok: false, error: "not_found" }, { status: 404, headers: mcpHeaders });
          }
          return Response.json({ ok: true, server }, { status: 200, headers: mcpHeaders });
        }
        if (method === "DELETE") {
          const removed = await mcpServers.remove(id);
          if (!removed) {
            return Response.json({ ok: false, error: "not_found" }, { status: 404, headers: mcpHeaders });
          }
          return Response.json({ ok: true, removed: true }, { status: 200, headers: mcpHeaders });
        }
        return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405, headers: mcpHeaders });
      }

      return Response.json({ ok: false, error: "not_found" }, { status: 404, headers: mcpHeaders });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "mcp_server_error";
      const colonIdx = msg.indexOf(":");
      const code = colonIdx > 0 ? msg.slice(0, colonIdx).trim() : "mcp_server_error";
      const status = code === "duplicate_id" ? 409 : 400;
      return Response.json({ ok: false, error: code, detail: msg }, { status, headers: mcpHeaders });
    }
  };

  const diffReview = new DiffReviewService({
    workspaceRoot: options.diffWorkspaceRoot ?? process.cwd(),
  });
  const diffReviewApi = createDiffReviewApi({
    service: diffReview,
    authorize: isOwnerRequest,
  });

  const spendClock = options.clock ? () => options.clock!().getTime() : undefined;
  const spendTracker = new SpendTracker({
    filePath: join(defaultDataDir, "spend.json"),
    ...(spendClock ? { clock: spendClock } : {}),
  });
  await spendTracker.load();

  const missionsFilePath = join(defaultDataDir, "missions-state.json");
  const readMissionsSafe = async (): Promise<Mission[]> => {
    try {
      const raw = JSON.parse(await readFile(missionsFilePath, "utf8")) as { missions?: unknown };
      return Array.isArray(raw.missions) ? (raw.missions as Mission[]) : [];
    } catch {
      return [];
    }
  };

  const operationsHub = new OperationsHub({
    spend: spendTracker,
    ...(spendClock ? { clock: spendClock } : {}),
    getWaiting: async (): Promise<WaitingItem[]> => {
      const [proposals, missions] = await Promise.all([
        brainGuard.listProposals("pending").catch(() => []),
        readMissionsSafe(),
      ]);
      const approvals = chatRuntime.approvals.listApprovals("pending");
      const items: WaitingItem[] = [];
      for (const a of approvals) {
        items.push({
          id: a.id,
          kind: "approval",
          title: a.toolName,
          detail: a.actionSummary,
          source: a.connectorId,
          createdAt: a.createdAt,
          actionPath: `/api/approvals/${encodeURIComponent(a.id)}/decide`,
        });
      }
      for (const p of proposals) {
        items.push({
          id: p.id,
          kind: "brain_proposal",
          title: p.title || p.note,
          detail: p.note,
          source: p.agent,
          createdAt: p.createdAt,
          actionPath: `/api/brain/proposals/${encodeURIComponent(p.id)}/accept`,
        });
      }
      for (const m of missions) {
        if (m.status === "awaiting_approval") {
          items.push({
            id: m.id,
            kind: "mission_approval",
            title: m.objective,
            detail: `Mission ${m.id} awaiting approval`,
            source: m.team[0] ?? "missions",
            createdAt: m.createdAt,
            actionPath: `/api/missions/${encodeURIComponent(m.id)}/approve`,
          });
        }
      }
      return items;
    },
    getWork: async (): Promise<WorkItem[]> => {
      const [boardState, missions] = await Promise.all([
        boardStore.getState().catch(() => ({ version: 1 as const, tasks: [], runs: [], notes: [], reminders: [], whiteboard: [], orders: [] })),
        readMissionsSafe(),
      ]);
      const items: WorkItem[] = [];
      const runsById = new Map(boardState.runs.map((r) => [r.id, r]));
      const seenRunIds = new Set<string>();

      for (const order of boardState.orders) {
        const linkedRun = order.runId ? runsById.get(order.runId) : undefined;
        if (linkedRun) seenRunIds.add(linkedRun.id);
        let status: WorkItemStatus = "queued";
        if (linkedRun?.status === "running") status = "running";
        else if (linkedRun?.status === "failed" || linkedRun?.status === "stopped") status = "review";
        else if (order.status === "done" || order.status === "cancelled" || linkedRun?.status === "done") status = "done";
        else if (order.status === "dispatched") status = "running";
        items.push({
          id: order.id,
          kind: "order",
          title: order.title,
          status,
          owner: order.targetAgent,
          updatedAt: linkedRun?.endedAt ?? linkedRun?.startedAt ?? order.dispatchedAt ?? order.createdAt,
        });
      }

      for (const run of boardState.runs) {
        if (seenRunIds.has(run.id)) continue;
        const status: WorkItemStatus =
          run.status === "running" ? "running" : run.status === "done" ? "done" : "review";
        items.push({
          id: run.id,
          kind: "order",
          title: run.label,
          status,
          owner: run.agentId,
          updatedAt: run.endedAt ?? run.startedAt,
        });
      }

      for (const m of missions) {
        let status: WorkItemStatus = "queued";
        if (m.status === "running") status = "running";
        else if (m.status === "review" || m.status === "stopped") status = "review";
        else if (m.status === "delivered" || m.status === "cancelled") status = "done";
        const progress = m.steps.length > 0
          ? Math.round((m.steps.filter((s) => s.status === "done").length / m.steps.length) * 100)
          : undefined;
        items.push({
          id: m.id,
          kind: "mission",
          title: m.objective,
          status,
          owner: m.team[0] ?? "missions",
          ...(progress !== undefined ? { progress } : {}),
          updatedAt: m.finishedAt ?? m.lastTick ?? m.createdAt,
        });
      }

      return items;
    },
    getCrew: async (): Promise<CrewStatusItem[]> => {
      const [boardState, crewState] = await Promise.all([
        boardStore.getState().catch(() => ({ version: 1 as const, tasks: [], runs: [], notes: [], reminders: [], whiteboard: [], orders: [] })),
        crewStore.getState().catch(() => ({ version: 1 as const, roles: [], members: [] })),
      ]);
      const primaryId = registry.getPrimaryConnectorId();
      const pendingApprovals = chatRuntime.approvals.listApprovals("pending");
      const activeRuns = boardState.runs.filter((r) => r.status === "running");
      const activeMembers = crewState.members.filter((m) => m.status === "active");
      const items: CrewStatusItem[] = [];

      for (const adapter of registry.listAdapters()) {
        const enabled = registry.isEnabled(adapter.id);
        const run = activeRuns.find((r) => r.agentId === adapter.id);
        const waitingApproval = pendingApprovals.some((a) => a.connectorId === adapter.id);
        const matchedMember = activeMembers.find((m) => m.connectorId === adapter.id);
        const status: CrewStatusItem["status"] = !enabled
          ? "disabled"
          : run
            ? "working"
            : waitingApproval
              ? "waiting"
              : "idle";
        items.push({
          id: adapter.id,
          name: adapter.label ?? adapter.id,
          role: matchedMember?.roleId ?? "connector",
          enabled,
          primary: primaryId === adapter.id,
          status,
          ...(run ? { activeWork: run.label } : {}),
        });
      }

      const existingIds = new Set(items.map((item) => item.id));
      for (const member of activeMembers) {
        if (existingIds.has(member.id)) continue;
        const enabled = registry.isEnabled(member.connectorId);
        const run = activeRuns.find((r) => r.agentId === member.id || r.agentId === member.connectorId);
        const waitingApproval = pendingApprovals.some((a) => a.connectorId === member.connectorId);
        const status: CrewStatusItem["status"] = !enabled
          ? "disabled"
          : run
            ? "working"
            : waitingApproval
              ? "waiting"
              : "idle";
        items.push({
          id: member.id,
          name: member.name,
          role: member.roleId,
          enabled,
          primary: primaryId === member.connectorId,
          status,
          ...(run ? { activeWork: run.label } : {}),
        });
      }

      return items;
    },
  });

  const operationsApi = createOperationsApi({
    hub: operationsHub,
    spend: spendTracker,
    authorize: isOwnerRequest,
  });

  const secretsStatusApi = (request: Request): Response | null => {
    const path = new URL(request.url).pathname;
    if (path !== "/api/secrets") return null;
    const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (!isOwnerRequest(request)) {
      return Response.json({ ok: false, error: "agent_cannot_manage_secrets" }, { status: 403, headers });
    }
    if (request.method !== "GET") {
      return Response.json({ ok: false, error: "method_not_allowed" }, { status: 405, headers });
    }
    return Response.json({ ok: true, status: secrets.status() }, { status: 200, headers });
  };

  const wsServer = await createWorkspaceServer({
    initial: caesarState,
    stateFile: options.stateFile,
    host: options.host,
    port: options.port,
    allowRemote: options.allowRemote,
    authorize: options.authorize,
    io: options.io,
    clock: options.clock,
    available: () => sampleRegistry.map(item => item.id),
    apiFallback: async request => secretsStatusApi(request) ?? (await operationsApi(request)) ?? (await mcpServersApi(request)) ?? (await diffReviewApi(request)) ?? (await harnessApi(request)) ?? (await egressApi(request)) ?? (await updaterApi(request)) ?? (await setupApi(request)) ?? (await deviceApi(request)) ?? (await slice6Api(request)) ?? (await slice7Api(request)) ?? (await slice8Api(request)) ?? (await brainApi(request)) ?? chatApi(request),
    fallback: async request => {
      const path = new URL(request.url).pathname;
      const relative = files[path];
      if (path === "/src/core.js") {
        if (embeddedFiles?.[path] !== undefined) return new Response(embeddedFiles[path], { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
        const source = await Bun.file(resolve(root, "../workspaces/src/index.ts")).text();
        const js = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
        return new Response(js, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
      }
      if (path === "/src/client.js" || path === "/src/chat-ui.js" || path === "/src/tabularium.js" || path === "/src/updater-ui.js" || path === "/src/slice6-ui.js" || path === "/src/theme-ui.js" || path === "/src/command-palette.js" || path === "/src/operator-ui.js" || path === "/src/operations-ui.js" || path === "/src/caesar-widgets.js" || path === "/src/chibi-caesar.js" || path === "/src/mobile-pwa.js") {
        if (embeddedFiles?.[path] !== undefined) return new Response(embeddedFiles[path], { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
        const relativeTs = files[path];
        if (!relativeTs) return new Response("Not found", { status: 404 });
        const file = Bun.file(resolve(root, relativeTs));
        if (!(await file.exists())) return new Response("Not found", { status: 404 });
        const source = await file.text();
        const js = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
        return new Response(js, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
      }
      if (!relative) return new Response("Not found", { status: 404 });
      if (embeddedFiles?.[path] !== undefined) {
        const raw = embeddedFiles[path];
        const body = raw.startsWith("base64:") ? Buffer.from(raw.slice(7), "base64") : raw;
        return new Response(body, { headers: { "content-type": mime[relative.slice(relative.lastIndexOf("."))] ?? "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
      }
      const file = Bun.file(resolve(root, relative));
      if (!(await file.exists())) return new Response("Not found", { status: 404 });
      const ext = relative.slice(relative.lastIndexOf("."));
      return new Response(file, { headers: { "content-type": mime[ext] ?? "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    },
  });

  return {
    ...wsServer,
    chatRuntime,
    connectors: registry,
    secrets,
    egressPolicy,
    brain: brainVault,
    updater: options.updater ?? null,
    modules: moduleHost,
    board: boardStore,
    crew: crewStore,
    terminal: terminalManager,
    devices: deviceRegistry,
    business: businessStore,
    skills: skillsManager,
    omarchy: omarchyBridge,
    desktopMemory,
    desktopScribe,
    desktopClipboard,
    desktopSearch,
    cua,
    localEngines,
    licenseRegistry,
    aiActivityLog,
    voiceService,
    mediaQueue,
    integrations,
    mcpServers,
    diffReview,
    operations: {
      hub: operationsHub,
      spend: spendTracker,
    },
    harness: {
      tools: harnessTools,
      verification: harnessVerification,
      consolidator: harnessConsolidator,
      swarm: harnessSwarm,
      vault: harnessVault,
      scheduler: harnessScheduler,
    },
    async close() {
      await chatRuntime.shutdown();
      await wsServer.close();
    },
  };
}

if (import.meta.main) {
  const server = await createShellServer({ port: Number(process.env.PORT ?? 0) });
  console.log(`Shell screen: http://127.0.0.1:${server.port}/`);
}
