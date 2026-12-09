// A-004: a self-test report and a doctor command. Every check says ok, degraded or failed in plain
// words, and every non-ok check names the fix.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { detectAgents, offerable } from "./agents.ts";
import type { ConnectorRegistry } from "../../connectors/src/index.ts";

export type CheckStatus = "ok" | "degraded" | "failed";
export interface DoctorCheck { id: string; label: string; status: CheckStatus; detail: string; fix: string | null }
export interface DoctorReport { status: CheckStatus; checks: DoctorCheck[]; checkedAt: string }

export interface DoctorDeps {
  dataDir: string;
  registry?: ConnectorRegistry;
  secrets?: { status(): { backend: string; fallback: boolean; reason: string | null; permissionsRepaired?: boolean } };
  sandbox?: { checkAvailable(): Promise<string | null> };
  updater?: { readBuildStamp(): Promise<{ state: string; version: string; reason?: string }> };
  bunVersion?: string;
  clock?: () => Date;
}

export const MIN_BUN = "1.1.0";
const RANK: Record<CheckStatus, number> = { ok: 0, degraded: 1, failed: 2 };

function versionAtLeast(v: string, min: string): boolean {
  const a = v.split(/[.-]/).slice(0, 3).map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

type Check = (deps: DoctorDeps) => Promise<Omit<DoctorCheck, "id" | "label">>;
const CHECKS: { id: string; label: string; run: Check }[] = [
  { id: "runtime", label: "Runtime", async run(d) {
    const v = d.bunVersion ?? Bun.version;
    return versionAtLeast(v, MIN_BUN)
      ? { status: "ok", detail: `Bun ${v}.`, fix: null }
      : { status: "failed", detail: `Bun ${v} is older than ${MIN_BUN}.`, fix: `Update Bun to ${MIN_BUN} or newer (bun upgrade).` };
  } },
  { id: "data", label: "Data folder", async run(d) {
    const probe = join(d.dataDir, `.doctor-${process.pid}-${Date.now()}`);
    try {
      await mkdir(d.dataDir, { recursive: true });
      await writeFile(probe, "ok", { mode: 0o600 });
      await rm(probe, { force: true });
      return { status: "ok", detail: `${d.dataDir} is writable.`, fix: null };
    } catch (err: unknown) {
      return { status: "failed", detail: `${d.dataDir} cannot be written (${(err as NodeJS.ErrnoException).code ?? "error"}).`, fix: `Give your user write access to ${d.dataDir}, or free disk space.` };
    }
  } },
  { id: "agents", label: "Agents", async run(d) {
    if (!d.registry) return { status: "degraded", detail: "Agent detection is not available here.", fix: "Open the app to check agents." };
    const agents = await detectAgents(d.registry);
    const offered = offerable(agents), proven = agents.filter(a => a.proven);
    if (!offered.length) {
      const missing = agents.map(a => `${a.label}: ${a.state.replace("_", " ")}`).join("; ");
      return {
        status: "failed",
        detail: agents.length ? `No enabled agent is ready to use. ${missing}.` : "No enabled agent is configured.",
        fix: agents.find(a => a.fix)?.fix ?? "Install or connect an agent (Claude Code, Codex, Ollama, Grok, OpenBot, Hermes, or custom CLI/HTTP), then run the doctor again.",
      };
    }
    if (!proven.length) return { status: "degraded", detail: `${offered.map(a => a.label).join(", ")} found, none has answered a test yet.`, fix: "Run the first-contact test in Setup." };
    return { status: "ok", detail: `Answered a test: ${proven.map(a => a.label).join(", ")}.`, fix: null };
  } },
  { id: "secrets", label: "Secret storage", async run(d) {
    if (!d.secrets) return { status: "degraded", detail: "Secret storage was not checked.", fix: "Open the app to check secret storage." };
    const s = d.secrets.status();
    if (!s.fallback) return { status: "ok", detail: "Secrets are in the system keyring.", fix: null };
    return { status: "degraded", detail: `Secrets are in a private file (mode 600), not the keyring (${s.reason ?? "unavailable"}).`, fix: "Install and unlock a keyring (GNOME Keyring or KWallet with libsecret's secret-tool) to move them there." };
  } },
  { id: "sandbox", label: "Module sandbox", async run(d) {
    if (!d.sandbox) return { status: "degraded", detail: "Module sandbox was not checked.", fix: "Open the app to check modules." };
    const why = await d.sandbox.checkAvailable();
    return why === null
      ? { status: "ok", detail: "Modules run in an isolated sandbox.", fix: null }
      : { status: "failed", detail: `Modules cannot run: ${why}.`, fix: "Install bubblewrap (Arch: pacman -S bubblewrap; Debian/Ubuntu: apt install bubblewrap) and allow user namespaces." };
  } },
  { id: "updater", label: "Updates", async run(d) {
    if (!d.updater) return { status: "degraded", detail: "No update source is set up.", fix: "Updates will appear here once an update channel is configured." };
    const stamp = await d.updater.readBuildStamp();
    return stamp.state === "ready"
      ? { status: "ok", detail: `Version ${stamp.version}, nothing in progress.`, fix: null }
      : { status: "degraded", detail: stamp.reason ?? `An update to ${stamp.version} is in progress.`, fix: "Wait for it to finish; if the app was closed during it, restart to recover." };
  } },
];

export async function runDoctor(deps: DoctorDeps): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  for (const c of CHECKS) {
    try { checks.push({ id: c.id, label: c.label, ...(await c.run(deps)) }); }
    catch (err: unknown) {
      checks.push({ id: c.id, label: c.label, status: "failed", detail: `The check itself failed: ${err instanceof Error ? err.message : String(err)}.`, fix: "Run the doctor again; if it repeats, report it." });
    }
  }
  const status = checks.reduce<CheckStatus>((w, c) => (RANK[c.status] > RANK[w] ? c.status : w), "ok");
  return { status, checks, checkedAt: (deps.clock ?? (() => new Date()))().toISOString() };
}

const MARK: Record<CheckStatus, string> = { ok: "OK  ", degraded: "WARN", failed: "FAIL" };
export function formatReport(r: DoctorReport): string {
  const lines = [`Caesar doctor: ${r.status === "ok" ? "all good" : r.status === "degraded" ? "works, with warnings" : "something needs fixing"}`];
  for (const c of r.checks) {
    lines.push(`${MARK[c.status]} ${c.label}: ${c.detail}`);
    if (c.fix) lines.push(`     Fix: ${c.fix}`);
  }
  return lines.join("\n");
}

/** Exit code for scripts: 0 all good, 1 warnings, 2 something failed. */
export const exitCodeFor = (r: DoctorReport) => RANK[r.status];
