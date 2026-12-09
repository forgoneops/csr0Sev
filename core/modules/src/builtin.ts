import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ModuleHost } from "./host.ts";
import type { InstalledModuleRecord } from "./types.ts";

export interface BuiltinModuleSpec {
  readonly id: string;
  readonly dir: string;
}

export const BUILTIN_SLICE6_MODULES: readonly BuiltinModuleSpec[] = [
  { id: "caesar-board", dir: "caesar-board" },
  { id: "caesar-crew", dir: "caesar-crew" },
  { id: "caesar-terminal", dir: "caesar-terminal" },
  { id: "caesar-widgets", dir: "caesar-widgets" },
  { id: "caesar-marketplace", dir: "caesar-marketplace" },
  { id: "caesar.devices", dir: "caesar-devices" },
] as const;

export const BUILTIN_SLICE6_MODULE_IDS = [
  "caesar-board",
  "caesar-crew",
  "caesar-terminal",
  "caesar-widgets",
  "caesar-marketplace",
  "caesar.devices",
] as const;

export type BuiltinSlice6ModuleId = (typeof BUILTIN_SLICE6_MODULE_IDS)[number];

export interface BuiltinRegistrationResult {
  id: BuiltinSlice6ModuleId;
  dir: string;
  ok: boolean;
  alreadyInstalled?: boolean;
  module?: InstalledModuleRecord;
  error?: string;
}

/**
 * Registers all six Slice 6 built-in modules (board, crew, terminal, widgets,
 * marketplace, devices) into a ModuleHost using each module's on-disk
 * manifest.json + sha256 + subprocess sandbox smoke test. Idempotent.
 */
export async function registerBuiltinSlice6Modules(
  host: ModuleHost,
  modulesRoot: string = resolve(import.meta.dir, "../../../modules"),
): Promise<BuiltinRegistrationResult[]> {
  await host.load();
  const results: BuiltinRegistrationResult[] = [];
  for (const spec of BUILTIN_SLICE6_MODULES) {
    const id = spec.id as BuiltinSlice6ModuleId;
    const existing = host.get(id);
    if (existing) {
      results.push({ id, dir: spec.dir, ok: true, alreadyInstalled: true, module: existing });
      continue;
    }
    const modDir = join(modulesRoot, spec.dir);
    try {
      const raw = JSON.parse(await readFile(join(modDir, "manifest.json"), "utf8")) as unknown;
      const installed = await host.install(raw, modDir);
      if (installed.ok) {
        results.push({ id, dir: spec.dir, ok: true, module: installed.module });
      } else {
        results.push({ id, dir: spec.dir, ok: false, error: `${installed.code}: ${installed.error}` });
      }
    } catch (err: unknown) {
      results.push({ id, dir: spec.dir, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

export const BUILTIN_SLICE7_MODULES: readonly BuiltinModuleSpec[] = [
  { id: "caesar-business", dir: "caesar-business" },
  { id: "caesar-missions", dir: "caesar-missions" },
] as const;

export const BUILTIN_SLICE7_MODULE_IDS = ["caesar-business", "caesar-missions"] as const;
export type BuiltinSlice7ModuleId = (typeof BUILTIN_SLICE7_MODULE_IDS)[number];

export interface BuiltinSlice7RegistrationResult {
  id: BuiltinSlice7ModuleId;
  dir: string;
  ok: boolean;
  alreadyInstalled?: boolean;
  module?: InstalledModuleRecord;
  error?: string;
}

/**
 * Registers the built-in Slice 7 modules (`caesar-business`, `caesar-missions`) into a ModuleHost
 * using on-disk manifest.json + sha256 + OS-sandboxed smoke tests. Idempotent.
 */
export async function registerBuiltinSlice7Modules(
  host: ModuleHost,
  modulesRoot: string = resolve(import.meta.dir, "../../../modules"),
): Promise<BuiltinSlice7RegistrationResult[]> {
  await host.load();
  const results: BuiltinSlice7RegistrationResult[] = [];
  for (const spec of BUILTIN_SLICE7_MODULES) {
    const id = spec.id as BuiltinSlice7ModuleId;
    const existing = host.get(id);
    if (existing) {
      results.push({ id, dir: spec.dir, ok: true, alreadyInstalled: true, module: existing });
      continue;
    }
    const modDir = join(modulesRoot, spec.dir);
    try {
      const raw = JSON.parse(await readFile(join(modDir, "manifest.json"), "utf8")) as unknown;
      const installed = await host.install(raw, modDir);
      if (installed.ok) {
        results.push({ id, dir: spec.dir, ok: true, module: installed.module });
      } else {
        results.push({ id, dir: spec.dir, ok: false, error: `${installed.code}: ${installed.error}` });
      }
    } catch (err: unknown) {
      results.push({ id, dir: spec.dir, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

export const BUILTIN_SLICE8_MODULES: readonly BuiltinModuleSpec[] = [
  { id: "caesar-desktop", dir: "caesar-desktop" },
  { id: "caesar-engines", dir: "caesar-engines" },
  { id: "caesar-voice", dir: "caesar-voice" },
  { id: "caesar-media", dir: "caesar-media" },
  { id: "caesar-integrations", dir: "caesar-integrations" },
] as const;

export const BUILTIN_SLICE8_MODULE_IDS = [
  "caesar-desktop",
  "caesar-engines",
  "caesar-voice",
  "caesar-media",
  "caesar-integrations",
] as const;
export type BuiltinSlice8ModuleId = (typeof BUILTIN_SLICE8_MODULE_IDS)[number];

export interface BuiltinSlice8RegistrationResult {
  id: BuiltinSlice8ModuleId;
  dir: string;
  ok: boolean;
  alreadyInstalled?: boolean;
  module?: InstalledModuleRecord;
  error?: string;
}

/**
 * Registers all five Slice 8 built-in modules (`caesar-desktop`, `caesar-engines`,
 * `caesar-voice`, `caesar-media`, `caesar-integrations`) into a ModuleHost using
 * on-disk manifest.json + sha256 + OS-sandboxed smoke tests. Idempotent.
 */
export async function registerBuiltinSlice8Modules(
  host: ModuleHost,
  modulesRoot: string = resolve(import.meta.dir, "../../../modules"),
): Promise<BuiltinSlice8RegistrationResult[]> {
  await host.load();
  const results: BuiltinSlice8RegistrationResult[] = [];
  for (const spec of BUILTIN_SLICE8_MODULES) {
    const id = spec.id as BuiltinSlice8ModuleId;
    const existing = host.get(id);
    if (existing) {
      results.push({ id, dir: spec.dir, ok: true, alreadyInstalled: true, module: existing });
      continue;
    }
    const modDir = join(modulesRoot, spec.dir);
    try {
      const raw = JSON.parse(await readFile(join(modDir, "manifest.json"), "utf8")) as unknown;
      const installed = await host.install(raw, modDir);
      if (installed.ok) {
        results.push({ id, dir: spec.dir, ok: true, module: installed.module });
      } else {
        results.push({ id, dir: spec.dir, ok: false, error: `${installed.code}: ${installed.error}` });
      }
    } catch (err: unknown) {
      results.push({ id, dir: spec.dir, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
