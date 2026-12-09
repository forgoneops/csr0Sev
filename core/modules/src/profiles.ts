import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ScopedKeyScope, ScopedStorageEntry } from "./types.ts";

const VALID_SCOPES = new Set<ScopedKeyScope>(["profile", "connection", "module"]);

export class ScopeViolationError extends Error {
  constructor(readonly code: "scope_required" | "invalid_scope" | "invalid_key" | "inactive_profile", message: string) {
    super(message);
    this.name = "ScopeViolationError";
  }
}

export interface ScopedProfileStoreOptions {
  filePath?: string;
  initialProfileId?: string;
  clock?: () => Date;
}

/**
 * A-086: Profiles and connections never leak state into each other;
 * every stored key declares its scope ("profile" | "connection" | "module")
 * and scopeId. Switching profiles exposes zero keys from any other profile.
 */
export class ScopedProfileStore {
  private readonly filePath: string | null;
  private readonly clock: () => Date;
  private activeProfileId: string;
  private entries = new Map<string, ScopedStorageEntry>();
  private loaded = false;

  constructor(options: ScopedProfileStoreOptions = {}) {
    this.filePath = options.filePath ? resolve(options.filePath) : null;
    this.activeProfileId = options.initialProfileId ?? "default";
    this.clock = options.clock ?? (() => new Date());
  }

  /** Profile keys belong to their own profile; connection and module keys to the active profile. */
  private ownerOf(scope: ScopedKeyScope, scopeId: string): string {
    return scope === "profile" ? scopeId : this.activeProfileId;
  }
  private compositeKey(profileId: string, scope: ScopedKeyScope, scopeId: string, key: string): string {
    return `${profileId}\u0000${scope}\u0000${scopeId}\u0000${key}`;
  }
  /** Reading another profile's keys while it is not active is a leak (A-086). */
  private assertReadable(scope: ScopedKeyScope, scopeId: string): void {
    if (scope === "profile" && scopeId.trim() !== this.activeProfileId) {
      throw new ScopeViolationError("inactive_profile", `Profile '${scopeId}' is not the active profile.`);
    }
  }

  private assertScope(scope: ScopedKeyScope | undefined, scopeId: string | undefined, key: string): void {
    if (!scope || !scopeId?.trim()) {
      throw new ScopeViolationError("scope_required", "Every stored key must declare both scope and scopeId.");
    }
    if (!VALID_SCOPES.has(scope)) {
      throw new ScopeViolationError("invalid_scope", `Unsupported scope '${String(scope)}'.`);
    }
    if (!key.trim()) {
      throw new ScopeViolationError("invalid_key", "Key must be a non-empty string.");
    }
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    if (this.filePath) {
      try {
        const raw = await readFile(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as { activeProfileId?: string; entries?: ScopedStorageEntry[] };
        if (typeof parsed.activeProfileId === "string" && parsed.activeProfileId.trim()) {
          this.activeProfileId = parsed.activeProfileId;
        }
        if (Array.isArray(parsed.entries)) {
          for (const e of parsed.entries) {
            this.assertScope(e.scope, e.scopeId, e.key);
            if (typeof e.profileId !== "string" || !e.profileId.trim()) {
              throw new ScopeViolationError("scope_required", "Stored entry has no owning profile.");
            }
            this.entries.set(this.compositeKey(e.profileId, e.scope, e.scopeId, e.key), e);
          }
        }
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      }
    }
    this.loaded = true;
  }

  private async save(): Promise<void> {
    if (!this.filePath) return;
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${randomUUID()}`;
    let fh: Awaited<ReturnType<typeof open>> | undefined;
    try {
      fh = await open(tmp, "wx", 0o600);
      await fh.writeFile(
        JSON.stringify({ version: 1, activeProfileId: this.activeProfileId, entries: [...this.entries.values()] }, null, 2),
      );
      await fh.sync();
      await fh.close();
      fh = undefined;
      await rename(tmp, this.filePath);
    } catch (err) {
      try {
        await fh?.close();
      } catch {}
      try {
        await rm(tmp, { force: true });
      } catch {}
      throw err;
    }
  }

  getActiveProfileId(): string {
    return this.activeProfileId;
  }

  async switchProfile(profileId: string): Promise<string> {
    await this.load();
    const trimmed = profileId.trim();
    if (!trimmed) throw new ScopeViolationError("scope_required", "Profile id must not be empty.");
    this.activeProfileId = trimmed;
    await this.save();
    return this.activeProfileId;
  }

  async setScoped(scope: ScopedKeyScope, scopeId: string, key: string, value: unknown): Promise<ScopedStorageEntry> {
    await this.load();
    this.assertScope(scope, scopeId, key);
    const entry: ScopedStorageEntry = {
      profileId: this.ownerOf(scope, scopeId.trim()),
      scope,
      scopeId: scopeId.trim(),
      key: key.trim(),
      value: structuredClone(value),
      updatedAt: this.clock().toISOString(),
    };
    this.entries.set(this.compositeKey(entry.profileId, entry.scope, entry.scopeId, entry.key), entry);
    await this.save();
    return structuredClone(entry);
  }

  async getScoped(scope: ScopedKeyScope, scopeId: string, key: string): Promise<ScopedStorageEntry | null> {
    await this.load();
    this.assertScope(scope, scopeId, key);
    this.assertReadable(scope, scopeId);
    const sid = scopeId.trim();
    const found = this.entries.get(this.compositeKey(this.ownerOf(scope, sid), scope, sid, key.trim()));
    return found ? structuredClone(found) : null;
  }

  async listScoped(scope: ScopedKeyScope, scopeId: string): Promise<ScopedStorageEntry[]> {
    await this.load();
    this.assertScope(scope, scopeId, "_");
    this.assertReadable(scope, scopeId);
    const sid = scopeId.trim();
    const owner = this.ownerOf(scope, sid);
    return [...this.entries.values()]
      .filter((e) => e.profileId === owner && e.scope === scope && e.scopeId === sid)
      .map((e) => structuredClone(e));
  }

  async listActiveProfileEntries(): Promise<ScopedStorageEntry[]> {
    return this.listScoped("profile", this.activeProfileId);
  }

  async getActiveProfileValue(key: string): Promise<unknown> {
    const entry = await this.getScoped("profile", this.activeProfileId, key);
    return entry ? entry.value : undefined;
  }
}
