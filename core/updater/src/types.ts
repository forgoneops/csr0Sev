export type ReleaseChannel = "stable" | "beta" | "nightly";

export interface ReleaseFileEntry {
  path: string;
  content: string;
  sha256: string;
  required?: boolean;
  mergeableJson?: boolean;
}

export interface ReleasePayload {
  version: string;
  buildId: string;
  channel: ReleaseChannel;
  publishedAt: string;
  changelog: { en: string; pl: string };
  files: ReleaseFileEntry[];
}

export interface SignedRelease {
  payload: ReleasePayload;
  keyId: string;
  signature: string;
}

export interface BuildStamp {
  version: string;
  buildId: string;
  channel: ReleaseChannel;
  state: "ready" | "updating";
  updatedAt: string;
  reason?: string;
  /** While updating: the updater process and the pre-update backup, so an interrupted update can be undone. */
  pid?: number;
  backupId?: string;
}

export type StartupGuardResult =
  | { action: "ok"; stamp: BuildStamp }
  | { action: "wait"; reason: string; stamp: BuildStamp }
  | { action: "recover"; reason: string; stamp: BuildStamp }
  | { action: "relaunch"; reason: string; stamp: BuildStamp; runningBuildId: string };

export interface ThreeSignalGateResult {
  ok: boolean;
  signals: {
    signatureValid: boolean;
    baselineSelfCheck: boolean;
    moduleSmokeTests: boolean;
  };
  details: string[];
}

export interface OwnerEditDisposition {
  path: string;
  action: "replaced" | "merged" | "kept_both" | "restored_required";
  keptCopyPath?: string;
}

export interface UpdateReceipt {
  id: string;
  fromVersion: string;
  toVersion: string;
  channel: ReleaseChannel;
  outcome: "applied" | "rolled_back" | "refused";
  reason?: string;
  backupId?: string;
  ownerEdits: OwnerEditDisposition[];
  gate: ThreeSignalGateResult;
  startedAt: string;
  finishedAt: string;
}

export type BackupCategory = "settings" | "notes" | "memory" | "runtime";

export interface BackupEntry {
  path: string;
  category: BackupCategory;
  sha256: string;
  sizeBytes: number;
  /** File bytes, base64, so binaries survive. sha256 is over the raw bytes. */
  content: string;
  encoding: "base64";
  /** Permission bits (e.g. 0o600 for secrets) restored as they were. */
  mode: number;
}

export interface BackupArchive {
  version: 1;
  id: string;
  label: string;
  createdAt: string;
  entries: BackupEntry[];
}

export interface BackupPreview {
  id: string;
  label: string;
  createdAt: string;
  totalFiles: number;
  totalBytes: number;
  categories: Record<BackupCategory, number>;
  entries: Array<{ path: string; category: BackupCategory; sizeBytes: number; sha256: string }>;
}
