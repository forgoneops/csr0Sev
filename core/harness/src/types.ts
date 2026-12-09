export interface BilingualText {
  en: string;
  pl: string;
}

export type ToolRisk = "read" | "write" | "exec";

export interface CaesarToolContext {
  connectorId?: string;
  sessionId?: string;
  approved?: boolean;
  signal?: AbortSignal;
}

export interface CaesarToolDefinition<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
> {
  id: string;
  name: string;
  description: BilingualText;
  risk: ToolRisk;
  requiresApproval: boolean;
  inputSchema: Record<string, unknown>;
  execute: (args: TArgs, ctx: CaesarToolContext) => Promise<TResult> | TResult;
}

export interface CaesarToolDescriptor {
  id: string;
  name: string;
  description: BilingualText;
  risk: ToolRisk;
  requiresApproval: boolean;
  inputSchema: Record<string, unknown>;
}

export type ToolInvokeResult<TResult = unknown> =
  | {
      ok: true;
      toolId: string;
      data: TResult;
    }
  | {
      ok: false;
      error: string;
      toolId: string;
      detail?: string;
    };

export interface VerificationCheck {
  id: string;
  label: string;
  passed: boolean;
  evidence: string;
  required: boolean;
}

export interface VerificationReport {
  verdict: "pass" | "fail";
  checks: VerificationCheck[];
  missingEvidence: string[];
  checkedAt: string;
}

export interface ConsolidationInput {
  sessionId: string;
  sourceConnectorId: string;
  summary: string;
  facts: string[];
  decisions: string[];
  title?: string;
  targetDir?: string;
}

export interface ConsolidationProposal {
  path: string;
  title: string;
  content: string;
  sourceConnectorId: string;
  createdAt: string;
}

export interface SwarmTask {
  id: string;
  title: string;
  prompt: string;
  connectorId?: string;
  category?: string;
}

export interface SwarmTaskResult {
  id: string;
  connectorId: string;
  status: "completed" | "failed" | "refused";
  output?: string;
  error?: string;
  durationMs: number;
}

export interface SwarmRunResult {
  runId: string;
  status: "completed" | "partial" | "failed";
  tasks: SwarmTaskResult[];
  startedAt: string;
  finishedAt: string;
}
