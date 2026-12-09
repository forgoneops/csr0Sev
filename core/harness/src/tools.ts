import type {
  CaesarToolContext,
  CaesarToolDefinition,
  CaesarToolDescriptor,
  ToolInvokeResult,
} from "./types.ts";

export class CaesarToolRegistry {
  private readonly tools = new Map<string, CaesarToolDefinition>();

  register<TArgs extends Record<string, unknown>, TResult>(
    tool: CaesarToolDefinition<TArgs, TResult>,
  ): void {
    const id = tool.id.trim();
    if (!id) {
      throw new Error("Tool id must be a non-empty string.");
    }
    this.tools.set(id, { ...tool, id } as unknown as CaesarToolDefinition);
  }

  unregister(toolId: string): boolean {
    return this.tools.delete(toolId);
  }

  get(toolId: string): CaesarToolDefinition | undefined {
    return this.tools.get(toolId);
  }

  list(): CaesarToolDescriptor[] {
    return [...this.tools.values()].map((tool) => ({
      id: tool.id,
      name: tool.name,
      description: { ...tool.description },
      risk: tool.risk,
      requiresApproval: tool.requiresApproval,
      inputSchema: structuredClone(tool.inputSchema),
    }));
  }

  async invoke(
    toolId: string,
    args: Record<string, unknown> = {},
    ctx: CaesarToolContext = {},
  ): Promise<ToolInvokeResult> {
    const tool = this.tools.get(toolId);
    if (!tool) {
      return {
        ok: false,
        error: "tool_not_found",
        toolId,
      };
    }

    if (tool.requiresApproval && !ctx.approved) {
      return {
        ok: false,
        error: "approval_required",
        toolId,
      };
    }

    const safeArgs =
      args && typeof args === "object" && !Array.isArray(args) ? args : {};

    try {
      const data = await tool.execute(safeArgs, ctx);
      return {
        ok: true,
        toolId,
        data,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: "tool_execution_failed",
        toolId,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export interface BuiltinCaesarToolDeps {
  listWorkspaces?: () => Promise<unknown> | unknown;
  recallBrain?: (args: { query: string; limit?: number }) => Promise<unknown> | unknown;
  proposeBrain?: (args: {
    path: string;
    content: string;
    sourceAgent: string;
  }) => Promise<unknown> | unknown;
  orderBoard?: (args: {
    title: string;
    detail?: string;
    assignee?: string;
  }) => Promise<unknown> | unknown;
  missionStatus?: (args: { missionId?: string }) => Promise<unknown> | unknown;
  searchQuery?: (args: { query: string; scope?: string }) => Promise<unknown> | unknown;
  runDoctor?: () => Promise<unknown> | unknown;
}

function requireString(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Missing required string argument '${field}'.`);
  }
  return value.trim();
}

function optionalString(args: Record<string, unknown>, field: string): string | undefined {
  const value = args[field];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function optionalPositiveInt(args: Record<string, unknown>, field: string): number | undefined {
  const value = args[field];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}

export function createBuiltinCaesarTools(
  deps: BuiltinCaesarToolDeps,
  registry = new CaesarToolRegistry(),
): CaesarToolRegistry {
  registry.register({
    id: "workspace.list",
    name: "List Workspaces",
    description: {
      en: "List registered CAESAR workspaces and their metadata.",
      pl: "Wyświetl zarejestrowane przestrzenie robocze CAESAR i ich metadane.",
    },
    risk: "read",
    requiresApproval: false,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    execute: async () => {
      if (!deps.listWorkspaces) {
        throw new Error("workspace.list handler is not configured.");
      }
      return await deps.listWorkspaces();
    },
  });

  registry.register({
    id: "brain.recall",
    name: "Recall Brain Notes",
    description: {
      en: "Search CAESAR Brain notes and memory entries for relevant context.",
      pl: "Przeszukaj notatki i pamięć CAESAR Brain w poszukiwaniu istotnego kontekstu.",
    },
    risk: "read",
    requiresApproval: false,
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      if (!deps.recallBrain) {
        throw new Error("brain.recall handler is not configured.");
      }
      const query = requireString(args, "query");
      const limit = optionalPositiveInt(args, "limit");
      return await deps.recallBrain({ query, ...(limit !== undefined ? { limit } : {}) });
    },
  });

  registry.register({
    id: "brain.propose",
    name: "Propose Brain Note",
    description: {
      en: "Submit a Markdown note proposal to the CAESAR Brain owner-approval pipeline.",
      pl: "Wyślij propozycję notatki Markdown do kolejki akceptacji właściciela CAESAR Brain.",
    },
    risk: "write",
    requiresApproval: true,
    inputSchema: {
      type: "object",
      required: ["path", "content"],
      properties: {
        path: { type: "string", minLength: 1 },
        content: { type: "string", minLength: 1 },
        sourceAgent: { type: "string" },
      },
      additionalProperties: false,
    },
    execute: async (args, ctx) => {
      if (!deps.proposeBrain) {
        throw new Error("brain.propose handler is not configured.");
      }
      const path = requireString(args, "path");
      const content = requireString(args, "content");
      const sourceAgent =
        optionalString(args, "sourceAgent") ?? ctx.connectorId ?? "caesar-harness";
      return await deps.proposeBrain({ path, content, sourceAgent });
    },
  });

  registry.register({
    id: "board.order",
    name: "Create Board Order",
    description: {
      en: "Post an actionable work order onto the CAESAR board.",
      pl: "Dodaj zlecenie robocze na tablicę zadań CAESAR.",
    },
    risk: "write",
    requiresApproval: true,
    inputSchema: {
      type: "object",
      required: ["title"],
      properties: {
        title: { type: "string", minLength: 1 },
        detail: { type: "string" },
        assignee: { type: "string" },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      if (!deps.orderBoard) {
        throw new Error("board.order handler is not configured.");
      }
      const title = requireString(args, "title");
      const detail = optionalString(args, "detail");
      const assignee = optionalString(args, "assignee");
      return await deps.orderBoard({
        title,
        ...(detail ? { detail } : {}),
        ...(assignee ? { assignee } : {}),
      });
    },
  });

  registry.register({
    id: "mission.status",
    name: "Mission Status",
    description: {
      en: "Inspect the current state and progress of CAESAR missions.",
      pl: "Sprawdź bieżący stan i postęp misji CAESAR.",
    },
    risk: "read",
    requiresApproval: false,
    inputSchema: {
      type: "object",
      properties: {
        missionId: { type: "string" },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      if (!deps.missionStatus) {
        throw new Error("mission.status handler is not configured.");
      }
      const missionId = optionalString(args, "missionId");
      return await deps.missionStatus({ ...(missionId ? { missionId } : {}) });
    },
  });

  registry.register({
    id: "search.query",
    name: "Search Query",
    description: {
      en: "Run a read-only search across CAESAR workspaces and indexed context.",
      pl: "Uruchom wyszukiwanie tylko do odczytu w przestrzeniach roboczych i indeksie CAESAR.",
    },
    risk: "read",
    requiresApproval: false,
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1 },
        scope: { type: "string" },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      if (!deps.searchQuery) {
        throw new Error("search.query handler is not configured.");
      }
      const query = requireString(args, "query");
      const scope = optionalString(args, "scope");
      return await deps.searchQuery({ query, ...(scope ? { scope } : {}) });
    },
  });

  registry.register({
    id: "doctor.run",
    name: "Run CAESAR Doctor",
    description: {
      en: "Run CAESAR diagnostics to inspect local health, connectors, and readiness.",
      pl: "Uruchom diagnostykę CAESAR, aby sprawdzić stan lokalny, konektory i gotowość.",
    },
    risk: "read",
    requiresApproval: false,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    execute: async () => {
      if (!deps.runDoctor) {
        throw new Error("doctor.run handler is not configured.");
      }
      return await deps.runDoctor();
    },
  });

  return registry;
}
