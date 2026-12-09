export type ConnectorId = "hermes" | "claude" | "codex" | "agy" | (string & {});

export type ConnectorProtocol = "acp" | "mcp" | "cli" | "http";

export type ConnectorScope = "local" | "cloud";

export type TransportState =
  | "ready"
  | "installed_only"
  | "signed_out"
  | "not_installed"
  | "version_unsupported"
  | "connected_useless"
  | "error";

export type EffortLevel = "low" | "medium" | "high";

export type CrewRoom = "lair" | "audience";

export interface ConnectorCapabilities {
  streaming: boolean;
  tools: boolean;
  thinking: boolean;
  attachments: string[]; // MIME types or prefixes like "text/*", "image/*"
}

export interface ConnectorModel {
  id: string;
  label: string;
  provider: string;
  local: boolean;
  efforts: EffortLevel[];
}

export interface ConnectorHealth {
  id: ConnectorId;
  installed: boolean;
  signedIn: boolean;
  proven: boolean;
  transportState: TransportState;
  version: string | null;
  minVersion: string;
  detail: string | null;
  checkedAt: string;
}

export interface AttachmentInput {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  content?: string;
}

export interface TurnMessageInput {
  role: "system" | "user" | "assistant";
  content: string;
  attachments?: AttachmentInput[];
}

export interface ConnectorTurnRequest {
  sessionId: string;
  turnId: string;
  model: string;
  effort?: EffortLevel;
  room: CrewRoom;
  messages: TurnMessageInput[];
  attachments?: AttachmentInput[];
  budgetRemainingTokens?: number;
}

export interface StructuredConnectorError {
  code: string;
  cause: string;
  fix: string;
  action: "retry" | "switch_model" | "reauth" | "check_connector" | "none";
  retryable: boolean;
}

export type ConnectorEvent =
  | { type: "delta"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; result: unknown; durationMs: number; error?: string }
  | {
      type: "approval_required";
      toolName: string;
      actionSummary: string;
      payload: Record<string, unknown>;
    }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | { type: "error"; error: StructuredConnectorError }
  | { type: "done" };

export interface CrewMemberInfo {
  id: ConnectorId;
  name: string;
  role: { en: string; pl: string };
  monogram: string;
  accent: string;
  defaultRoom: CrewRoom;
}

export interface ConnectorEgressTarget {
  host: string;
  trigger: string;
}

export interface ConnectorAdapter {
  readonly id: ConnectorId;
  readonly label: string;
  readonly protocol: ConnectorProtocol;
  readonly scope: ConnectorScope;
  readonly minVersion: string;
  readonly capabilities: ConnectorCapabilities;
  readonly crew: CrewMemberInfo;
  readonly egress?: ConnectorEgressTarget;
  detect(opts?: { signal?: AbortSignal }): Promise<ConnectorHealth>;
  models(opts?: { signal?: AbortSignal }): Promise<ConnectorModel[]>;
  stream(request: ConnectorTurnRequest, opts?: { signal?: AbortSignal }): AsyncIterable<ConnectorEvent>;
}

export interface RouteTarget {
  connectorId: ConnectorId;
  modelId: string;
}

export interface RoutingCategory {
  id: string;
  label: string;
  chain: RouteTarget[];
}

export interface RoutingPolicy {
  version: number;
  defaultCategory: string;
  categories: Record<string, RoutingCategory>;
}

export interface RouteRecord {
  id: string;
  category: string;
  connectorId: ConnectorId;
  modelId: string;
  reason: string;
  fallbackIndex: number;
  status: "prepared" | "completed" | "failed";
  preparedAt: string;
  finishedAt?: string;
  errorCode?: string;
}

export type CustomConnectorKind = "openai-http" | "generic-cli" | "webhook";

export interface CustomConnectorConfig {
  id: ConnectorId;
  label: string;
  kind: CustomConnectorKind;
  scope: ConnectorScope;
  endpoint?: string;
  apiKeyEnv?: string;
  binary?: string;
  args?: string[];
  models: ConnectorModel[];
  crew?: Partial<CrewMemberInfo>;
  enabled?: boolean;
}

export interface ConnectorPreset {
  id: string;
  label: string;
  description: string;
  kind: CustomConnectorKind;
  scope: ConnectorScope;
  endpoint?: string;
  apiKeyEnv?: string;
  binary?: string;
  args?: string[];
  models: ConnectorModel[];
  crew?: Partial<CrewMemberInfo>;
}

export interface ConnectorRegistryConfig {
  version: 1;
  primaryConnectorId: ConnectorId | null;
  disabledIds: ConnectorId[];
  customConnectors: CustomConnectorConfig[];
}
