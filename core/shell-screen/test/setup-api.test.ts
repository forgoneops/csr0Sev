import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShellServer } from "../src/index.ts";
import type { ConnectorAdapter } from "../../connectors/src/index.ts";

let dir = "";
let server: Awaited<ReturnType<typeof createShellServer>> | null = null;
afterEach(async () => { await server?.close(); server = null; if (dir) await rm(dir, { recursive: true, force: true }); });

const adapter: ConnectorAdapter = {
  id: "hermes", label: "Stub Hermes", protocol: "cli", scope: "local", minVersion: "1.0.0",
  capabilities: { streaming: true, tools: false, thinking: false, attachments: [] },
  crew: { id: "hermes", name: "Caesar", role: { en: "t", pl: "t" }, monogram: "C", accent: "#175b45", defaultRoom: "lair" },
  egress: { host: "hermes.example.com", trigger: "chat" },
  async detect() { return { id: "hermes", installed: true, signedIn: true, proven: false, transportState: "ready", version: "1.0.0", minVersion: "1.0.0", detail: "ok", checkedAt: "2026-12-07T00:00:00Z" }; },
  async models() { return [{ id: "m1", label: "m1", provider: "stub", local: true, efforts: ["low"] }]; },
  async *stream() { yield { type: "delta", text: "ready" }; yield { type: "done" }; },
};

test("the shell serves the owner-only setup API: state, detect, doctor", async () => {
  dir = await mkdtemp(join(tmpdir(), "caesar-shell-setup-"));
  server = await createShellServer({ stateFile: join(dir, "state.json"), host: "127.0.0.1", port: 0, connectors: [adapter], secretsKeyring: false });
  await server.egressPolicy.setTarget("hermes.example.com", "chat", true);
  const base = `http://127.0.0.1:${server.port}/api/setup`;
  const state = await (await fetch(`${base}/state`)).json() as any;
  expect(state).toMatchObject({ ok: true, state: { step: "welcome", completed: false } });
  const detect = await (await fetch(`${base}/detect`, { method: "POST" })).json() as any;
  expect(detect.offered).toEqual(["hermes"]);
  await server.egressPolicy.setTarget("hermes.example.com", "chat", false);
  const denied = await (await fetch(`${base}/detect`, { method: "POST" })).json() as any;
  expect(denied.offered).toEqual([]); // denied host: not offered
  expect(denied.agents[0]).toMatchObject({ id: "hermes", state: "egress_blocked", egress: { host: "hermes.example.com", trigger: "chat" }, fix: "Allow hermes.example.com so CAESAR can check and use Stub Hermes." });
  await server.egressPolicy.setTarget("hermes.example.com", "chat", true);
  const again = await (await fetch(`${base}/detect`, { method: "POST" })).json() as any;
  expect(again.offered).toEqual(["hermes"]); // allowed again: detected and offered
  expect(again.agents[0].state).toBe("ready");
  const doctor = await (await fetch(`${base}/doctor`)).json() as any;
  expect(doctor.report.checks.map((c: { id: string }) => c.id)).toEqual(["runtime", "data", "agents", "secrets", "sandbox", "updater"]);
  expect(doctor.report.checks.find((c: { id: string }) => c.id === "secrets").status).toBe("degraded"); // file fallback is said plainly
  expect((await fetch(`${base}/state`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);
}, 30_000);
