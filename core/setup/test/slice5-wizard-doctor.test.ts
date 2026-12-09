import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ConnectorRegistry, type ConnectorAdapter, type ConnectorEvent, type TransportState } from "../../connectors/src/index.ts";
import { EgressPolicyStore } from "../../egress/src/index.ts";
import {
  applyWizard, assessModelFit, availableActions, createSetupApi, detectAgents, exitCodeFor, formatReport, initialWizard,
  offerable, parseWizard, proveAgent, runDoctor, summary, WizardError, type DoctorDeps, type WizardAction, type WizardState,
} from "../src/index.ts";

let dir = "";
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "caesar-setup5-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const GB = 1024 ** 3;
function stub(id: string, opts: { state?: TransportState; events?: ConnectorEvent[]; hang?: boolean; models?: string[]; egress?: boolean } = {}): ConnectorAdapter {
  const state = opts.state ?? "ready";
  return {
    id, label: `Stub ${id}`, protocol: "cli", scope: "local", minVersion: "1.0.0",
    capabilities: { streaming: true, tools: false, thinking: false, attachments: [] },
    crew: { id, name: id, role: { en: "t", pl: "t" }, monogram: "S", accent: "#175b45", defaultRoom: "lair" },
    ...(opts.egress ? { egress: { host: `${id}.example.com`, trigger: "chat" } } : {}),
    async detect() {
      return { id, installed: state !== "not_installed", signedIn: state === "ready" || state === "installed_only", proven: false, transportState: state, version: "1.0.0", minVersion: "1.0.0", detail: state, checkedAt: "2026-12-07T00:00:00Z" };
    },
    async models() { return (opts.models ?? ["m1"]).map(m => ({ id: m, label: m, provider: "stub", local: true, efforts: ["low"] as const })) as never; },
    async *stream(_req, o) {
      if (opts.hang) await new Promise((_r, reject) => o?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      for (const ev of opts.events ?? [{ type: "delta", text: "ready" }, { type: "done" }] as ConnectorEvent[]) yield ev;
    },
  } as ConnectorAdapter;
}
const registryOf = (...adapters: ConnectorAdapter[]) => new ConnectorRegistry({ adapters, routing: { filePath: join(dir, "routing.json") } });

describe("A-001/A-002 detection", () => {
  test("installed, signed in and proven are separate; a signed-out tool is shown as signed out and not offered", async () => {
    const reg = registryOf(stub("good"), stub("out", { state: "signed_out" }), stub("none", { state: "not_installed" }), stub("old", { state: "version_unsupported" }));
    const agents = await detectAgents(reg);
    expect(Object.fromEntries(agents.map(a => [a.id, [a.installed, a.signedIn, a.proven, a.state]]))).toEqual({
      good: [true, true, false, "ready"], out: [true, false, false, "signed_out"], none: [false, false, false, "not_installed"], old: [true, false, false, "needs_update"],
    });
    expect(agents.find(a => a.id === "out")!.fix).toContain("Sign in");
    expect(offerable(agents).map(a => a.id)).toEqual(["good"]);
  });
});

describe("A-003 first-contact proof", () => {
  test("only a real answer earns proven; it then sorts first", async () => {
    const reg = registryOf(stub("a"), stub("b"));
    const proof = await proveAgent(reg, "b");
    expect(proof).toMatchObject({ ok: true, modelId: "m1", reply: "ready", error: null });
    expect(reg.getCachedHealth("b")?.proven).toBe(true);
    expect(offerable(await detectAgents(reg)).map(a => a.id)).toEqual(["b", "a"]);
  });

  const failures: [string, Parameters<typeof stub>[1], string][] = [
    ["provider error after a clean start", { events: [{ type: "delta", text: "partial" }, { type: "error", error: { code: "provider_auth", cause: "Invalid API key", fix: "Sign in again", action: "reauth", retryable: false } }, { type: "done" }] }, "provider_auth"],
    ["an empty answer", { events: [{ type: "done" }] }, "empty_answer"],
    ["an answer that never finishes", { events: [{ type: "delta", text: "hi" }] }, "incomplete"],
    ["no model", { models: [] }, "no_model"],
    ["no answer in time", { hang: true }, "timeout"],
  ];
  for (const [label, opts, code] of failures) {
    test(`fails on ${label}, and the agent is marked failing`, async () => {
      const reg = registryOf(stub("x", opts));
      const proof = await proveAgent(reg, "x", { timeoutMs: 300 });
      expect(proof.ok).toBe(false);
      expect(proof.error?.code).toBe(code);
      expect(proof.error?.fix.length).toBeGreaterThan(5);
      expect((await reg.probe("x"))?.transportState).toBe("connected_useless");
    });
  }

  test("goes through the egress policy: undeclared host refused, disabled host denied, enabled host proven", async () => {
    const policy = new EgressPolicyStore({ filePath: join(dir, "egress.json") });
    await policy.load();
    expect((await proveAgent(registryOf(stub("nohost")), "nohost", { egressPolicy: policy })).error?.code).toBe("egress_undeclared");
    const reg = registryOf(stub("net", { egress: true }));
    const denied = await proveAgent(reg, "net", { egressPolicy: policy });
    expect(denied.error?.code).toBe("egress_denied");
    expect(denied.error?.fix).toContain("Allow");
    await policy.setTarget("net.example.com", "chat", true);
    expect((await proveAgent(reg, "net", { egressPolicy: policy })).ok).toBe(true);
  });
});

describe("A-005 hardware check before download", () => {
  const machine = (ramGb: number, diskGb = 500) => ({ ramBytes: ramGb * GB, freeRamBytes: ramGb * GB / 2, freeDiskBytes: diskGb * GB });
  test("an 8 GB machine refuses a model that needs more; tight and fits are said plainly", () => {
    const big = assessModelFit(9 * GB, machine(8));
    expect(big).toMatchObject({ fit: "too_big", canDownload: false });
    expect(big.reasons[0]).toContain("8.0 GB");
    expect(assessModelFit(5 * GB, machine(8))).toMatchObject({ fit: "tight", canDownload: true });
    expect(assessModelFit(2 * GB, machine(8))).toMatchObject({ fit: "fits", canDownload: true });
    expect(assessModelFit(2 * GB, machine(64, 1))).toMatchObject({ fit: "too_big", canDownload: false });
    expect(assessModelFit(2 * GB, machine(64, 3))).toMatchObject({ fit: "tight" });
    expect(() => assessModelFit(0, machine(8))).toThrow();
  });
});

describe("A-004 doctor", () => {
  const healthy = async (): Promise<DoctorDeps> => {
    const reg = registryOf(stub("a"));
    await proveAgent(reg, "a");
    return {
      dataDir: dir, registry: reg, bunVersion: "1.4.4",
      secrets: { status: () => ({ backend: "keyring", fallback: false, reason: null }) },
      sandbox: { checkAvailable: async () => null },
      updater: { readBuildStamp: async () => ({ state: "ready", version: "1.0.0" }) },
    };
  };

  test("all good: every check ok, exit code 0", async () => {
    const r = await runDoctor(await healthy());
    expect(r.checks.map(c => [c.id, c.status])).toEqual([["runtime", "ok"], ["data", "ok"], ["agents", "ok"], ["secrets", "ok"], ["sandbox", "ok"], ["updater", "ok"]]);
    expect(exitCodeFor(r)).toBe(0);
  });

  test("a removed dependency is named with its fix; degraded states are said plainly", async () => {
    const deps = await healthy();
    const noBwrap = await runDoctor({ ...deps, sandbox: { checkAvailable: async () => "bubblewrap (bwrap) is not installed" } });
    const sandbox = noBwrap.checks.find(c => c.id === "sandbox")!;
    expect(sandbox).toMatchObject({ status: "failed" });
    expect(sandbox.detail).toContain("bubblewrap (bwrap) is not installed");
    expect(sandbox.fix).toContain("bubblewrap");
    expect(exitCodeFor(noBwrap)).toBe(2);
    const text = formatReport(noBwrap);
    expect(text).toContain("FAIL Module sandbox");
    expect(text).toContain("Fix: Install bubblewrap");

    const fallback = await runDoctor({ ...deps, secrets: { status: () => ({ backend: "file", fallback: true, reason: "keyring_unavailable" }) } });
    expect(fallback.status).toBe("degraded");
    expect(fallback.checks.find(c => c.id === "secrets")!.detail).toContain("not the keyring");
    expect(exitCodeFor(fallback)).toBe(1);

    const unproven = await runDoctor({ ...deps, registry: registryOf(stub("b")) });
    expect(unproven.checks.find(c => c.id === "agents")).toMatchObject({ status: "degraded", fix: "Run the first-contact test in Setup." });
    const noAgents = await runDoctor({ ...deps, registry: registryOf(stub("c", { state: "not_installed" })) });
    expect(noAgents.checks.find(c => c.id === "agents")).toMatchObject({ status: "failed" });
    expect((await runDoctor({ ...deps, bunVersion: "1.0.9" })).checks[0]).toMatchObject({ status: "failed" });
    await writeFile(join(dir, "afile"), "x");
    expect((await runDoctor({ ...deps, dataDir: join(dir, "afile", "sub") })).checks.find(c => c.id === "data")).toMatchObject({ status: "failed" });
    const updating = await runDoctor({ ...deps, updater: { readBuildStamp: async () => ({ state: "updating", version: "2.0.0", reason: "Updating from 1.0.0 to 2.0.0" }) } });
    expect(updating.checks.find(c => c.id === "updater")).toMatchObject({ status: "degraded", detail: "Updating from 1.0.0 to 2.0.0" });
  });

  test("a check that throws is reported as failed, never crashes the doctor", async () => {
    const r = await runDoctor({ ...(await healthy()), sandbox: { checkAvailable: async () => { throw new Error("boom"); } } });
    expect(r.checks.find(c => c.id === "sandbox")).toMatchObject({ status: "failed", detail: "The check itself failed: boom." });
  });

  test("the doctor command runs on this machine and prints a parseable report", async () => {
    const proc = Bun.spawn([process.execPath, resolve(import.meta.dir, "../src/doctor-cli.ts"), "--json"], {
      env: { ...process.env, CAESAR_DATA_DIR: dir }, stdout: "pipe", stderr: "pipe",
    });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const report = JSON.parse(out);
    expect(report.checks.map((c: { id: string }) => c.id)).toEqual(["runtime", "data", "agents", "secrets", "sandbox", "updater"]);
    expect(code).toBe({ ok: 0, degraded: 1, failed: 2 }[report.status as "ok"]);
  }, 60_000);
});

describe("A-006 wizard always reaches its finish", () => {
  const ACTIONS: WizardAction[] = [
    { type: "next" }, { type: "back" }, { type: "skip" }, { type: "finish" },
    { type: "set_language", lang: "pl" }, { type: "set_language", lang: "en" },
    { type: "choose_agent", id: "a" }, { type: "choose_agent", id: "b" },
    { type: "proof_result", id: "a", ok: true }, { type: "proof_result", id: "a", ok: false }, { type: "proof_result", id: "b", ok: true },
  ];
  const key = (s: WizardState) => JSON.stringify(s);
  const step = (s: WizardState) => ACTIONS.flatMap(a => { try { return [applyWizard(s, a)]; } catch { return []; } });

  test("every reachable state has an action and a path to a completed wizard", () => {
    const seen = new Map<string, WizardState>();
    const queue = [initialWizard()];
    while (queue.length) {
      const s = queue.shift()!;
      if (seen.has(key(s))) continue;
      seen.set(key(s), s);
      queue.push(...step(s));
    }
    expect(seen.size).toBeGreaterThan(20);
    for (const s of seen.values()) {
      if (s.completed) continue;
      expect(availableActions(s).length).toBeGreaterThan(0);
      // Breadth-first search from this state must hit completed.
      const visited = new Set<string>(), q = [s];
      let found = false;
      while (q.length && !found) {
        const cur = q.shift()!;
        if (cur.completed) { found = true; break; }
        if (visited.has(key(cur))) continue;
        visited.add(key(cur));
        q.push(...step(cur));
      }
      expect(found).toBe(true);
    }
  });

  test("skip is always offered on optional steps, so no step ever blocks", () => {
    let s = initialWizard();
    s = applyWizard(s, { type: "next" });
    for (const expected of ["language", "agents", "model"]) {
      expect(s.step).toBe(expected as never);
      expect(availableActions(s)).toContain("skip");
      s = applyWizard(s, { type: "skip" });
    }
    expect(s.step).toBe("finish");
    expect(s.skipped).toEqual(["language", "agents", "proof", "model"]);
    s = applyWizard(s, { type: "finish" });
    expect(s.completed).toBe(true);
    expect(summary(s)).toEqual({ agentReady: false, notes: ["No agent chosen: you can chat once you add one in Settings.", "No local model chosen: agents use their own models."] });
  });

  test("next needs a choice or a passed test; wrong actions are refused without changing state", () => {
    let s = applyWizard(applyWizard(initialWizard(), { type: "next" }), { type: "next" });
    expect(() => applyWizard(s, { type: "next" })).toThrow(WizardError);
    s = applyWizard(applyWizard(s, { type: "choose_agent", id: "a" }), { type: "next" });
    expect(s.step).toBe("proof");
    expect(() => applyWizard(s, { type: "next" })).toThrow("not_allowed");
    expect(() => applyWizard(s, { type: "proof_result", id: "other", ok: true })).toThrow("invalid_action");
    s = applyWizard(s, { type: "proof_result", id: "a", ok: true });
    s = applyWizard(applyWizard(applyWizard(s, { type: "next" }), { type: "skip" }), { type: "finish" });
    expect(summary(s).agentReady).toBe(true);
    expect(() => applyWizard(s, { type: "back" })).toThrow("not_allowed");
  });

  test("a saved state that is damaged starts the wizard again", () => {
    expect(parseWizard({ step: "nowhere" })).toEqual(initialWizard());
    expect(parseWizard(null)).toEqual(initialWizard());
    const good = applyWizard(initialWizard(), { type: "next" });
    expect(parseWizard(JSON.parse(JSON.stringify(good)))).toEqual(good);
  });
});

describe("setup API", () => {
  const owner = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Request(`http://127.0.0.1/api/setup${path}`, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const make = (reg: ConnectorRegistry) => createSetupApi({
    stateFile: join(dir, "setup.json"), registry: reg, doctor: { dataDir: dir, registry: reg },
    machine: async () => ({ ramBytes: 8 * GB, freeRamBytes: 4 * GB, freeDiskBytes: 100 * GB }),
    authorize: r => r.headers.get("x-caesar-role") !== "agent",
  });

  test("walks the wizard, proves the chosen agent, survives a restart; agents are refused", async () => {
    const reg = registryOf(stub("a"), stub("off", { state: "signed_out" }));
    const api = make(reg);
    const call = async (r: Request) => { const res = (await api(r))!; return { status: res.status, body: await res.json() as any }; };
    expect((await call(owner("/state"))).body.state.step).toBe("welcome");
    expect((await call(owner("/detect", {}))).body.offered).toEqual(["a"]);
    for (const action of [{ type: "next" }, { type: "skip" }, { type: "choose_agent", id: "a" }, { type: "next" }]) {
      expect((await call(owner("/wizard", { action }))).status).toBe(200);
    }
    const proved = await call(owner("/prove", { connectorId: "a" }));
    expect(proved.body.proof.ok).toBe(true);
    expect(proved.body.state.proven).toBe(true);
    expect(proved.body.actions).toContain("next");
    expect((await call(owner("/wizard", { action: { type: "finish" } }))).status).toBe(409);
    const restarted = make(reg);
    const state = await (await restarted(owner("/state")))!.json() as any;
    expect(state.state).toMatchObject({ step: "proof", agent: "a", proven: true });

    expect((await call(owner("/hardware", { modelBytes: 9 * GB }))).body.report).toMatchObject({ fit: "too_big", canDownload: false });
    expect((await call(owner("/hardware", { modelBytes: -1 }))).status).toBe(400);
    expect((await call(owner("/prove", { connectorId: "nope" }))).status).toBe(404);
    expect((await call(owner("/wizard", { nope: 1 }))).status).toBe(400);
    expect((await call(owner("/doctor"))).body.report.checks.length).toBe(6);
    expect((await call(owner("/state", undefined, { "x-caesar-role": "agent" }))).status).toBe(403);
    expect((await call(owner("/unknown"))).status).toBe(404);
    expect(await api(new Request("http://127.0.0.1/api/chat/sessions"))).toBeNull();
  });
});
