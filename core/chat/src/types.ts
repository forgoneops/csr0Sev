import type {
  AttachmentInput,
  ConnectorId,
  CrewRoom,
  EffortLevel,
  RouteRecord,
  StructuredConnectorError,
} from "../../connectors/src/types.ts";

export type MessageRole = "user" | "assistant" | "system";

export type MessageStatus = "streaming" | "complete" | "stopped" | "error" | "lost";

export type ToolCallState = "running" | "waiting_approval" | "done" | "error" | "refused";

export interface ToolCallRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  state: ToolCallState;
  startedAt: string;
  durationMs?: number;
  result?: unknown;
  error?: string;
  approvalId?: string;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  thinking?: string;
  toolCalls?: ToolCallRecord[];
  attachments?: AttachmentInput[];
  status: MessageStatus;
  error?: StructuredConnectorError;
  route?: RouteRecord;
  createdAt: string;
  updatedAt: string;
}

export interface QueuedPrompt {
  id: string;
  content: string;
  attachments?: AttachmentInput[];
  createdAt: string;
  updatedAt: string;
}

export interface SessionBudget {
  maxTokens: number;
  usedTokens: number;
  status: "ok" | "reached";
}

export interface ChatSession {
  id: string;
  title: string;
  connectorId: ConnectorId;
  modelId: string;
  effort: EffortLevel;
  room: CrewRoom;
  budget: SessionBudget;
  messages: ChatMessage[];
  queue: QueuedPrompt[];
  activeTurnId: string | null;
  forkedFrom?: { sessionId: string; messageId?: string };
  createdAt: string;
  updatedAt: string;
}

export type ApprovalStatus = "pending" | "approved" | "edited" | "sent_back" | "rejected";
export type ApprovalDecisionAction = "approve" | "edit" | "send_back" | "reject";
export type ApprovalScope = "once" | "always";

export interface ApprovalItem {
  id: string;
  sessionId: string;
  turnId: string;
  connectorId: ConnectorId;
  toolName: string;
  actionSummary: string;
  payload: Record<string, unknown>;
  status: ApprovalStatus;
  decisionScope?: ApprovalScope;
  editedPayload?: Record<string, unknown>;
  note?: string;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: "owner";
}

export interface ApprovalRule {
  id: string;
  connectorId: ConnectorId;
  toolName: string;
  effect: "allow";
  createdAt: string;
}

export interface ChatPersistedState {
  version: number;
  sessions: ChatSession[];
  approvals: ApprovalItem[];
  approvalRules: ApprovalRule[];
  lockedTools: string[];
}

export type ChatStreamEvent =
  | { type: "snapshot"; session: ChatSession }
  | { type: "turn_start"; sessionId: string; turnId: string; messageId: string; route: RouteRecord }
  | { type: "delta"; sessionId: string; turnId: string; messageId: string; text: string }
  | { type: "thinking"; sessionId: string; turnId: string; messageId: string; text: string }
  | { type: "tool_update"; sessionId: string; turnId: string; messageId: string; tool: ToolCallRecord }
  | { type: "approval_pending"; sessionId: string; turnId: string; approval: ApprovalItem }
  | { type: "approval_decided"; sessionId: string; approval: ApprovalItem }
  | { type: "queue_updated"; sessionId: string; queue: QueuedPrompt[] }
  | { type: "budget_reached"; sessionId: string; budget: SessionBudget; actions: ["keep_going", "compact", "new_session"] }
  | { type: "system_error"; sessionId: string; turnId: string; messageId: string; error: StructuredConnectorError }
  | { type: "turn_end"; sessionId: string; turnId: string; messageId: string; status: MessageStatus };
