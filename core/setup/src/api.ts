// Owner-only setup surface: /api/setup/{state,wizard,detect,prove,hardware,doctor,migration/*}.
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { detectAgents, offerable, proveAgent } from "./agents.ts";
import { assessModelFit, readMachine, type MachineInfo } from "./hardware.ts";
import { runDoctor, type DoctorDeps } from "./doctor.ts";
import { buildGuide } from "./guide.ts";
import { applyMigration, discoverMigrationSources, previewMigration, type MigrationTargets } from "./migration.ts";
import { applyWizard, availableActions, initialWizard, parseWizard, summary, WizardError, type WizardAction, type WizardState } from "./wizard.ts";
import type { EgressPolicyStore } from "../../egress/src/index.ts";
import type { ConnectorRegistry } from "../../connectors/src/index.ts";

export interface SetupApiOptions {
  stateFile: string;
  registry: ConnectorRegistry;
  doctor: DoctorDeps;
  egressPolicy?: EgressPolicyStore;
  /** Injected in tests; default reads this machine. */
  machine?: () => Promise<MachineInfo>;
  authorize: (request: Request) => boolean | Promise<boolean>;
  proofTimeoutMs?: number;
  migration?: {
    homeDir?: string;
    extraFolders?: string[];
    targets?: MigrationTargets;
    maxFiles?: number;
  };
}

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const fail = (status: number, error: string) => json({ ok: false, error }, status);

async function body(request: Request): Promise<Record<string, unknown> | null> {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const text = await request.text();
  if (text.length > 16 * 1024) return null;
  try { const v: unknown = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; }
  catch { return null; }
}

export function createSetupApi(options: SetupApiOptions) {
  let state: WizardState | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

  async function load(): Promise<WizardState> {
    if (state) return state;
    try { state = parseWizard(JSON.parse(await readFile(options.stateFile, "utf8"))); }
    catch { state = initialWizard(); } // missing or unreadable: start the wizard again rather than block
    return state;
  }
  async function save(next: WizardState) {
    await mkdir(dirname(options.stateFile), { recursive: true });
    const tmp = `${options.stateFile}.tmp-${randomUUID()}`;
    const fh = await open(tmp, "wx", 0o600);
    try { await fh.writeFile(JSON.stringify(next)); await fh.sync(); } finally { await fh.close(); }
    try { await rename(tmp, options.stateFile); } catch (e) { await rm(tmp, { force: true }); throw e; }
    state = next;
  }
  const view = (s: WizardState) => ({ state: s, actions: availableActions(s), summary: summary(s) });
  const apply = (action: WizardAction) => serial(async () => { const next = applyWizard(await load(), action); await save(next); return next; });

  return async function setupApi(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/setup/")) return null;
    if (!(await options.authorize(request))) return fail(403, "owner_only");
    const route = `${request.method} ${url.pathname.slice("/api/setup".length)}`;
    try {
      switch (route) {
        case "GET /state": return json({ ok: true, ...view(await load()) });
        case "GET /guide": {
          const q = url.searchParams.get("lang");
          if (q !== null && q !== "en" && q !== "pl") return fail(400, "invalid_request");
          const wizard = await load();
          return json({ ok: true, guide: buildGuide(q ?? wizard.lang, { wizard, doctor: await runDoctor(options.doctor) }) });
        }
        case "GET /doctor": return json({ ok: true, report: await runDoctor(options.doctor) });
        case "POST /detect": {
          const agents = await detectAgents(options.registry);
          return json({ ok: true, agents, offered: offerable(agents).map(a => a.id) });
        }
        case "POST /wizard": {
          const b = await body(request);
          if (!b || typeof b.action !== "object" || !b.action) return fail(400, "invalid_request");
          return json({ ok: true, ...view(await apply(b.action as WizardAction)) });
        }
        case "POST /prove": {
          const b = await body(request);
          if (!b || typeof b.connectorId !== "string") return fail(400, "invalid_request");
          if (!options.registry.get(b.connectorId)) return fail(404, "connector_not_found");
          const proof = await proveAgent(options.registry, b.connectorId, { egressPolicy: options.egressPolicy, timeoutMs: options.proofTimeoutMs });
          // Record the result in the wizard when it is testing this agent.
          const s = await load();
          const next = s.step === "proof" && s.agent === b.connectorId ? await apply({ type: "proof_result", id: b.connectorId, ok: proof.ok }) : s;
          return json({ ok: true, proof, ...view(next) });
        }
        case "POST /hardware": {
          const b = await body(request);
          const bytes = b?.modelBytes;
          if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return fail(400, "invalid_request");
          const machine = await (options.machine ?? (() => readMachine(options.doctor.dataDir)))();
          return json({ ok: true, report: assessModelFit(bytes, machine) });
        }
        case "GET /migration/sources": {
          const sources = await discoverMigrationSources({
            homeDir: options.migration?.homeDir,
            extraFolders: options.migration?.extraFolders,
            maxFiles: options.migration?.maxFiles,
          });
          return json({ ok: true, sources });
        }
        case "POST /migration/preview": {
          const b = await body(request);
          if (!b || typeof b.rootDir !== "string" || !b.rootDir.trim()) return fail(400, "invalid_request");
          const maxFiles = typeof b.maxFiles === "number" ? b.maxFiles : options.migration?.maxFiles;
          const items = await previewMigration(b.rootDir, { maxFiles });
          return json({ ok: true, rootDir: b.rootDir, items });
        }
        case "POST /migration/apply": {
          const b = await body(request);
          if (
            !b
            || typeof b.rootDir !== "string"
            || !b.rootDir.trim()
            || !Array.isArray(b.itemIds)
            || !b.itemIds.every((id): id is string => typeof id === "string")
          ) {
            return fail(400, "invalid_request");
          }
          const rootDir = b.rootDir;
          const wanted = new Set(b.itemIds);
          const result = await serial(async () => {
            const allItems = await previewMigration(rootDir, { maxFiles: options.migration?.maxFiles });
            const selected = allItems.filter((item) => wanted.has(item.id));
            return applyMigration(selected, options.migration?.targets ?? {}, { allowedRoot: rootDir });
          });
          return json({ ok: true, result });
        }
        default: return fail(404, "not_found");
      }
    } catch (err: unknown) {
      if (err instanceof WizardError) return fail(409, err.code);
      return fail(500, "setup_failed");
    }
  };
}
