import type { ConsolidationInput, ConsolidationProposal } from "./types.ts";

export class ConsolidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ConsolidationError";
    this.code = code;
  }
}

export interface MemoryConsolidatorOptions {
  propose: (path: string, content: string, sourceAgent: string) => Promise<unknown> | unknown;
  baseDir?: string;
  clock?: () => Date;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;

export function sanitizePathSegment(raw: string, fieldName: string): string {
  if (typeof raw !== "string") {
    throw new ConsolidationError("invalid_path", `${fieldName} must be a non-empty string.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ConsolidationError("invalid_path", `${fieldName} must be a non-empty string.`);
  }
  if (
    CONTROL_CHAR_RE.test(trimmed) ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed.startsWith(".")
  ) {
    throw new ConsolidationError(
      "path_traversal",
      `${fieldName} contains disallowed path characters or traversal sequence.`,
    );
  }
  const slug = trimmed.replace(/\s+/g, "-").toLowerCase();
  if (!SAFE_SEGMENT_RE.test(slug)) {
    throw new ConsolidationError(
      "invalid_path",
      `${fieldName} must contain only alphanumeric characters, dots, dashes, or underscores.`,
    );
  }
  return slug;
}

function cleanLines(items: string[]): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export class MemoryConsolidator {
  private readonly propose: MemoryConsolidatorOptions["propose"];
  private readonly baseDir: string;
  private readonly clock: () => Date;

  constructor(options: MemoryConsolidatorOptions) {
    this.propose = options.propose;
    this.baseDir = sanitizePathSegment(options.baseDir ?? "consolidation", "baseDir");
    this.clock = options.clock ?? (() => new Date());
  }

  async consolidate(input: ConsolidationInput): Promise<ConsolidationProposal> {
    const safeSession = sanitizePathSegment(input.sessionId, "sessionId");
    const sourceConnectorId =
      typeof input.sourceConnectorId === "string" ? input.sourceConnectorId.trim() : "";
    if (!sourceConnectorId) {
      throw new ConsolidationError("invalid_connector", "sourceConnectorId is required.");
    }
    const summary = typeof input.summary === "string" ? input.summary.trim() : "";
    if (!summary) {
      throw new ConsolidationError("invalid_summary", "summary is required.");
    }

    const segments = [this.baseDir];
    if (input.targetDir !== undefined && input.targetDir !== "") {
      segments.push(sanitizePathSegment(input.targetDir, "targetDir"));
    }

    const now = this.clock();
    const createdAt = now.toISOString();
    const datePrefix = createdAt.slice(0, 10);
    const filename = `${datePrefix}-${safeSession}.md`;
    const path = [...segments, filename].join("/");

    const title =
      typeof input.title === "string" && input.title.trim()
        ? input.title.trim()
        : `Session Consolidation: ${safeSession}`;

    const facts = cleanLines(input.facts);
    const decisions = cleanLines(input.decisions);

    const lines: string[] = [
      `# ${title}`,
      "",
      `- Session: \`${safeSession}\``,
      `- Source Connector: \`${sourceConnectorId}\``,
      `- Created At: ${createdAt}`,
      "",
      "## Summary",
      "",
      summary,
      "",
      "## Facts",
      "",
      ...(facts.length > 0 ? facts.map((f) => `- ${f}`) : ["- _None recorded._"]),
      "",
      "## Decisions",
      "",
      ...(decisions.length > 0 ? decisions.map((d) => `- ${d}`) : ["- _None recorded._"]),
      "",
    ];

    const content = lines.join("\n");

    await this.propose(path, content, sourceConnectorId);

    return {
      path,
      title,
      content,
      sourceConnectorId,
      createdAt,
    };
  }
}
