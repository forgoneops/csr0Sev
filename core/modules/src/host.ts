import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { validateManifest, verifyModuleEntry } from "./manifest.ts";
import { SubprocessModuleSandboxRunner } from "./sandbox.ts";
import type {
  InstalledModuleRecord,
  ModuleGrant,
  ModuleManifest,
  ModuleSandboxRunner,
  ModuleSmokeResult,
} from "./types.ts";

interface PersistedModulesState {
  version: 1;
  modules: Array<InstalledModuleRecord & { moduleDir: string; previousDir?: string }>;
}

export interface ModuleHostOptions {
  stateFile?: string;
  runner?: ModuleSandboxRunner;
  clock?: () => Date;
}

export class ModuleHost {
  private readonly stateFile: string | null;
  private readonly runner: ModuleSandboxRunner;
  private readonly clock: () => Date;
  private records = new Map<string, InstalledModuleRecord & { moduleDir: string; previousDir?: string }>();
  private recoveryNotes: string[] = [];
  private mutex: Promise<unknown> = Promise.resolve();

  /** Serializes state changes so two concurrent installs cannot drop each other's record. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutex.then(fn, fn);
    this.mutex = run.catch(() => {});
    return run;
  }

  /** What load() had to set aside (corrupt state file, invalid records). Shown to the person. */
  recovery(): string[] { return [...this.recoveryNotes]; }

  constructor(options: ModuleHostOptions = {}) {
    this.stateFile = options.stateFile ? resolve(options.stateFile) : null;
    this.runner = options.runner ?? new SubprocessModuleSandboxRunner();
    this.clock = options.clock ?? (() => new Date());
    // State-changing calls run one at a time; invoke() stays concurrent so a slow module blocks nobody.
    for (const name of ["install", "update", "setEnabled", "remove", "rollback", "runAllSmokeTests"] as const) {
      const fn = (this[name] as (...a: unknown[]) => Promise<unknown>).bind(this);
      (this as Record<string, unknown>)[name] = (...args: unknown[]) => this.serial(() => fn(...args));
    }
  }

  private loading: Promise<void> | null = null;

  async load(): Promise<InstalledModuleRecord[]> {
    this.loading ??= this.loadOnce();
    await this.loading;
    return this.list();
  }

  private async loadOnce(): Promise<void> {
    if (this.stateFile) {
      try {
        const raw = await readFile(this.stateFile, "utf8");
        let parsed: Partial<PersistedModulesState> | null = null;
        try { parsed = JSON.parse(raw) as Partial<PersistedModulesState>; } catch {}
        if (!parsed || !Array.isArray(parsed.modules)) {
          // Keep the unreadable file for the person; start with no modules rather than refuse to start.
          const aside = `${this.stateFile}.corrupt-${this.clock().getTime()}`;
          await rename(this.stateFile, aside);
          this.recoveryNotes.push(`Module state was unreadable and was moved to ${aside}.`);
        } else {
          for (const rec of parsed.modules) {
            try {
              const manifest = validateManifest(rec?.manifest);
              if (typeof rec.moduleDir !== "string") throw new Error("moduleDir");
              const previousManifest = rec.previousManifest ? validateManifest(rec.previousManifest) : undefined;
              this.records.set(manifest.id, { ...rec, manifest, ...(previousManifest ? { previousManifest } : {}) });
            } catch {
              this.recoveryNotes.push(`Skipped an invalid module record (${String(rec?.manifest?.id ?? "unknown")}).`);
            }
          }
        }
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
      }
    }
  }

  private async save(): Promise<void> {
    if (!this.stateFile) return;
    await mkdir(dirname(this.stateFile), { recursive: true });
    const payload: PersistedModulesState = {
      version: 1,
      modules: [...this.records.values()],
    };
    const tmp = `${this.stateFile}.tmp-${randomUUID()}`;
    let fh: Awaited<ReturnType<typeof open>> | undefined;
    try {
      fh = await open(tmp, "wx", 0o600);
      await fh.writeFile(JSON.stringify(payload, null, 2));
      await fh.sync();
      await fh.close();
      fh = undefined;
      await rename(tmp, this.stateFile);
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

  list(): InstalledModuleRecord[] {
    return [...this.records.values()].map(({ moduleDir: _d, previousDir: _p, ...rec }) => structuredClone(rec));
  }

  get(id: string): InstalledModuleRecord | null {
    const found = this.records.get(id);
    if (!found) return null;
    const { moduleDir: _d, previousDir: _p, ...rec } = found;
    return structuredClone(rec);
  }

  /**
   * A-084: Install a module with manifest validation, checksum verification,
   * and sandboxed smoke test — live, without a restart.
   */
  async install(
    rawManifest: unknown,
    moduleDir: string,
  ): Promise<
    | { ok: true; module: InstalledModuleRecord }
    | { ok: false; code: string; error: string }
  > {
    await this.load();
    let manifest: ModuleManifest;
    let entryPath: string;
    try {
      manifest = validateManifest(rawManifest);
      entryPath = await verifyModuleEntry(moduleDir, manifest);
    } catch (err: unknown) {
      return {
        ok: false,
        code: (err as { code?: string })?.code ?? "invalid_manifest",
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (this.records.has(manifest.id)) {
      return { ok: false, code: "already_installed", error: `Module '${manifest.id}' is already installed.` };
    }

    const smoke = await this.executeSmoke(manifest, entryPath);
    if (!smoke.ok) {
      return {
        ok: false,
        code: "smoke_test_failed",
        error: smoke.error ?? `Smoke test failed for module '${manifest.id}'.`,
      };
    }

    const now = this.clock().toISOString();
    const record: InstalledModuleRecord & { moduleDir: string } = {
      manifest,
      moduleDir: resolve(moduleDir),
      status: "enabled",
      installedAt: now,
      updatedAt: now,
      lastSmoke: smoke,
    };
    this.records.set(manifest.id, record);
    await this.save();
    return { ok: true, module: this.get(manifest.id)! };
  }

  /**
   * A-084 / A-081: Update an installed module with post-update smoke test.
   * If the new version fails its smoke test, automatically rolls back to the
   * previous working version and keeps the host healthy.
   */
  async update(
    rawManifest: unknown,
    nextModuleDir: string,
  ): Promise<
    | { ok: true; module: InstalledModuleRecord }
    | { ok: false; code: string; rolledBack: boolean; error: string; module?: InstalledModuleRecord }
  > {
    await this.load();
    let nextManifest: ModuleManifest;
    let nextEntryPath: string;
    try {
      nextManifest = validateManifest(rawManifest);
      nextEntryPath = await verifyModuleEntry(nextModuleDir, nextManifest);
    } catch (err: unknown) {
      return {
        ok: false,
        code: (err as { code?: string })?.code ?? "invalid_manifest",
        rolledBack: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const existing = this.records.get(nextManifest.id);
    if (!existing) {
      return {
        ok: false,
        code: "not_installed",
        rolledBack: false,
        error: `Module '${nextManifest.id}' is not installed.`,
      };
    }

    const smoke = await this.executeSmoke(nextManifest, nextEntryPath);
    if (!smoke.ok) {
      // Automatic rollback: previous manifest and directory remain active
      existing.lastError = `Update to ${nextManifest.version} rolled back: ${smoke.error ?? "smoke test failed"}`;
      existing.updatedAt = this.clock().toISOString();
      await this.save();
      return {
        ok: false,
        code: "update_rolled_back",
        rolledBack: true,
        error: existing.lastError,
        module: this.get(nextManifest.id)!,
      };
    }

    const now = this.clock().toISOString();
    existing.previousManifest = structuredClone(existing.manifest);
    existing.previousDir = existing.moduleDir;
    existing.manifest = nextManifest;
    existing.moduleDir = resolve(nextModuleDir);
    existing.status = "enabled";
    existing.lastSmoke = smoke;
    existing.lastError = undefined;
    existing.updatedAt = now;
    await this.save();
    return { ok: true, module: this.get(nextManifest.id)! };
  }

  /**
   * Switchable modules (A-084 / A-226): enable or disable without restart.
   */
  async setEnabled(
    id: string,
    enabled: boolean,
  ): Promise<{ ok: true; module: InstalledModuleRecord } | { ok: false; code: string; error: string }> {
    await this.load();
    const rec = this.records.get(id);
    if (!rec) return { ok: false, code: "not_found", error: `Module '${id}' not found.` };
    if (!enabled && rec.manifest.required) {
      return { ok: false, code: "required_module", error: `Required module '${id}' cannot be disabled.` };
    }
    if (enabled) {
      let entryPath: string;
      try { entryPath = await verifyModuleEntry(rec.moduleDir, rec.manifest); }
      catch (err: unknown) {
        rec.status = "crashed";
        rec.lastError = err instanceof Error ? err.message : String(err);
        rec.updatedAt = this.clock().toISOString();
        await this.save();
        return { ok: false, code: (err as { code?: string })?.code ?? "invalid_entry_path", error: rec.lastError };
      }
      const smoke = await this.executeSmoke(rec.manifest, entryPath);
      rec.lastSmoke = smoke;
      if (!smoke.ok) {
        rec.status = "crashed";
        rec.lastError = smoke.error;
        rec.updatedAt = this.clock().toISOString();
        await this.save();
        return { ok: false, code: "smoke_test_failed", error: smoke.error ?? "Smoke test failed." };
      }
      rec.status = "enabled";
      rec.lastError = undefined;
    } else {
      rec.status = "disabled";
    }
    rec.updatedAt = this.clock().toISOString();
    await this.save();
    return { ok: true, module: this.get(id)! };
  }

  async remove(id: string): Promise<{ ok: true } | { ok: false; code: string; error: string }> {
    await this.load();
    const rec = this.records.get(id);
    if (!rec) return { ok: false, code: "not_found", error: `Module '${id}' not found.` };
    if (rec.manifest.required) {
      return { ok: false, code: "required_module", error: `Required module '${id}' cannot be removed.` };
    }
    this.records.delete(id);
    await this.save();
    return { ok: true };
  }

  /**
   * A-084 / K-1: Invoke a module inside the sandbox.
   * - Enforces declared grants.
   * - If the module crashes, catches the fault, switches the module off
   *   (`status: "crashed"`), and keeps the host running.
   */
  async invoke(
    id: string,
    action: string,
    payload: unknown = null,
    requiredGrant?: ModuleGrant,
  ): Promise<
    | { ok: true; result: unknown }
    | { ok: false; code: string; error: string; disabledAfterCrash?: boolean }
  > {
    await this.load();
    const rec = this.records.get(id);
    if (!rec) return { ok: false, code: "not_found", error: `Module '${id}' not found.` };
    if (rec.status !== "enabled") {
      return { ok: false, code: "module_not_enabled", error: `Module '${id}' is ${rec.status}.` };
    }
    const granted = new Set<ModuleGrant>(rec.manifest.grants);
    if (requiredGrant && !granted.has(requiredGrant)) {
      return {
        ok: false,
        code: "grant_denied",
        error: `Module '${id}' does not hold required grant '${requiredGrant}'.`,
      };
    }

    let entryPath: string;
    try {
      entryPath = await verifyModuleEntry(rec.moduleDir, rec.manifest);
    } catch (err: unknown) {
      rec.status = "crashed";
      rec.lastError = err instanceof Error ? err.message : String(err);
      rec.updatedAt = this.clock().toISOString();
      await this.save();
      return { ok: false, code: "checksum_mismatch", error: rec.lastError, disabledAfterCrash: true };
    }

    const res = await this.runner.invoke(rec.manifest, entryPath, action, payload, granted);
    if (!res.ok) {
      if (res.crashed) {
        rec.status = "crashed";
        rec.lastError = res.error ?? "Module crashed during invocation.";
        rec.updatedAt = this.clock().toISOString();
        await this.save();
        return {
          ok: false,
          code: "module_crashed",
          error: rec.lastError,
          disabledAfterCrash: true,
        };
      }
      return { ok: false, code: "module_error", error: res.error ?? "Module returned an error." };
    }

    return { ok: true, result: res.result };
  }

  /**
   * A-084: visible rollback to the version that was active before the last successful update.
   * The previous version must still verify and pass its smoke test, or nothing changes.
   */
  async rollback(
    id: string,
  ): Promise<{ ok: true; module: InstalledModuleRecord } | { ok: false; code: string; error: string }> {
    await this.load();
    const rec = this.records.get(id);
    if (!rec) return { ok: false, code: "not_found", error: `Module '${id}' not found.` };
    if (!rec.previousManifest || !rec.previousDir) {
      return { ok: false, code: "no_previous_version", error: `Module '${id}' has no earlier version to return to.` };
    }
    let smoke: ModuleSmokeResult;
    try {
      smoke = await this.executeSmoke(rec.previousManifest, await verifyModuleEntry(rec.previousDir, rec.previousManifest));
    } catch (err: unknown) {
      return { ok: false, code: (err as { code?: string })?.code ?? "invalid_entry_path", error: err instanceof Error ? err.message : String(err) };
    }
    if (!smoke.ok) return { ok: false, code: "smoke_test_failed", error: smoke.error ?? "Previous version failed its smoke test." };
    const from = rec.manifest.version;
    [rec.manifest, rec.previousManifest] = [rec.previousManifest, rec.manifest];
    [rec.moduleDir, rec.previousDir] = [rec.previousDir, rec.moduleDir];
    rec.status = "enabled";
    rec.lastSmoke = smoke;
    rec.lastError = `Rolled back from ${from} to ${rec.manifest.version}.`;
    rec.updatedAt = this.clock().toISOString();
    await this.save();
    return { ok: true, module: this.get(id)! };
  }

  /**
   * Runs smoke tests across every enabled module (used by updater's three-signal gate).
   */
  async runAllSmokeTests(): Promise<{ ok: boolean; results: Record<string, ModuleSmokeResult> }> {
    await this.load();
    const results: Record<string, ModuleSmokeResult> = {};
    let allOk = true;
    for (const rec of this.records.values()) {
      if (rec.status !== "enabled") continue;
      try {
        const entryPath = await verifyModuleEntry(rec.moduleDir, rec.manifest);
        const smoke = await this.executeSmoke(rec.manifest, entryPath);
        rec.lastSmoke = smoke;
        results[rec.manifest.id] = smoke;
        if (!smoke.ok) allOk = false;
      } catch (err: unknown) {
        const smoke: ModuleSmokeResult = {
          ok: false,
          checkedAt: this.clock().toISOString(),
          durationMs: 0,
          error: err instanceof Error ? err.message : String(err),
        };
        rec.lastSmoke = smoke;
        results[rec.manifest.id] = smoke;
        allOk = false;
      }
    }
    await this.save();
    return { ok: allOk, results };
  }

  private async executeSmoke(manifest: ModuleManifest, entryPath: string): Promise<ModuleSmokeResult> {
    const start = Date.now();
    const res = await this.runner.runSmoke(manifest, entryPath);
    return {
      ok: res.ok,
      checkedAt: this.clock().toISOString(),
      durationMs: Math.max(0, Date.now() - start),
      ...(res.error ? { error: res.error } : {}),
    };
  }
}
