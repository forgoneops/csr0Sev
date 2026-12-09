export type ModuleGrant =
  | "ui:panel"
  | "ui:livebar"
  | "storage:scoped"
  | "chat:command"
  | "events:subscribe"
  | "network:egress";

export interface ModuleManifest {
  id: string;
  name: string;
  version: string;
  required?: boolean;
  entry: string;
  grants: ModuleGrant[];
  sha256: string;
  description?: { en: string; pl: string };
}

export type ModuleStatus = "enabled" | "disabled" | "crashed" | "rolled_back";

export interface ModuleSmokeResult {
  ok: boolean;
  checkedAt: string;
  durationMs: number;
  error?: string;
}

export interface InstalledModuleRecord {
  manifest: ModuleManifest;
  previousManifest?: ModuleManifest;
  status: ModuleStatus;
  installedAt: string;
  updatedAt: string;
  lastSmoke: ModuleSmokeResult;
  lastError?: string;
}

export interface ModuleSandboxRunner {
  /**
   * Executes a module action or smoke test inside an isolated boundary
   * (separate worker/subprocess or strict fault-isolated harness) so a
   * crashing module can never bring down the host process (A-084 / K-1).
   */
  runSmoke(manifest: ModuleManifest, entryPath: string, timeoutMs?: number): Promise<{ ok: boolean; error?: string }>;
  invoke(
    manifest: ModuleManifest,
    entryPath: string,
    action: string,
    payload: unknown,
    granted: ReadonlySet<ModuleGrant>,
    timeoutMs?: number,
  ): Promise<{ ok: boolean; result?: unknown; error?: string; crashed?: boolean }>;
}

export interface ProcessIdentity {
  pid: number;
  startTime: number;
}

export interface ResourceOwnerRecord {
  resource: string;
  host: string;
  owner: ProcessIdentity;
  token: string;
  acquiredAt: string;
}

export type ScopedKeyScope = "profile" | "connection" | "module";

export interface ScopedStorageEntry {
  /** Profile that owns the entry. Connection and module keys live inside one profile. */
  profileId: string;
  scope: ScopedKeyScope;
  scopeId: string;
  key: string;
  value: unknown;
  updatedAt: string;
}
