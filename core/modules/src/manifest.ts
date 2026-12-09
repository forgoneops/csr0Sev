import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { ModuleGrant, ModuleManifest } from "./types.ts";

const MODULE_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;

export const ALLOWED_GRANTS: ReadonlySet<ModuleGrant> = new Set<ModuleGrant>([
  "ui:panel",
  "ui:livebar",
  "storage:scoped",
  "chat:command",
  "events:subscribe",
  "network:egress",
]);

export class ModuleValidationError extends Error {
  constructor(
    readonly code:
      | "invalid_manifest"
      | "invalid_entry_path"
      | "unknown_grant"
      | "checksum_mismatch",
    message: string,
  ) {
    super(message);
    this.name = "ModuleValidationError";
  }
}

export function sha256Hex(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function validateManifest(raw: unknown): ModuleManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModuleValidationError("invalid_manifest", "Manifest must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !MODULE_ID.test(obj.id)) {
    throw new ModuleValidationError("invalid_manifest", "Manifest id must match ^[a-z0-9][a-z0-9._-]{1,63}$.");
  }
  if (typeof obj.name !== "string" || !obj.name.trim()) {
    throw new ModuleValidationError("invalid_manifest", "Manifest name must be a non-empty string.");
  }
  if (typeof obj.version !== "string" || !SEMVER.test(obj.version)) {
    throw new ModuleValidationError("invalid_manifest", "Manifest version must be valid semver.");
  }
  if (typeof obj.entry !== "string" || !obj.entry.trim() || obj.entry.startsWith("/") || obj.entry.includes("..")) {
    throw new ModuleValidationError("invalid_entry_path", "Manifest entry must be a safe relative path.");
  }
  if (typeof obj.sha256 !== "string" || !SHA256_HEX.test(obj.sha256)) {
    throw new ModuleValidationError("invalid_manifest", "Manifest sha256 must be a 64-character lowercase hex digest.");
  }
  if (!Array.isArray(obj.grants)) {
    throw new ModuleValidationError("invalid_manifest", "Manifest grants must be an array.");
  }
  const grants: ModuleGrant[] = [];
  for (const g of obj.grants) {
    if (typeof g !== "string" || !ALLOWED_GRANTS.has(g as ModuleGrant)) {
      throw new ModuleValidationError("unknown_grant", `Unknown or disallowed module grant '${String(g)}'.`);
    }
    if (!grants.includes(g as ModuleGrant)) grants.push(g as ModuleGrant);
  }

  return {
    id: obj.id,
    name: obj.name.trim(),
    version: obj.version,
    required: obj.required === true,
    entry: obj.entry,
    grants,
    sha256: obj.sha256,
    ...(obj.description && typeof obj.description === "object"
      ? { description: obj.description as { en: string; pl: string } }
      : {}),
  };
}

export async function verifyModuleEntry(moduleDir: string, manifest: ModuleManifest): Promise<string> {
  const root = resolve(moduleDir);
  const entryPath = resolve(root, manifest.entry);
  if (entryPath !== root && !entryPath.startsWith(root + sep)) {
    throw new ModuleValidationError("invalid_entry_path", `Entry '${manifest.entry}' escapes module directory.`);
  }
  const bytes = await readFile(entryPath);
  const actual = sha256Hex(bytes);
  if (actual !== manifest.sha256) {
    throw new ModuleValidationError(
      "checksum_mismatch",
      `Module '${manifest.id}' checksum mismatch (expected ${manifest.sha256}, got ${actual}).`,
    );
  }
  return entryPath;
}
