import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorRegistry } from "../../connectors/src/index.ts";
import { applyWizard, buildGuide, PL_CHECKS, runDoctor, createSetupApi, GUIDE_LINKS, initialWizard, TOUR_IDS, tourText, type DoctorReport, type WizardState } from "../src/index.ts";

let dir = "";
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "caesar-guide-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const report = (checks: [string, "ok" | "degraded" | "failed"][]): DoctorReport => ({
  status: "ok", checkedAt: "2026-12-07T00:00:00Z",
  checks: checks.map(([id, status]) => ({ id, label: id.toUpperCase(), status, detail: `${id} detail.`, fix: status === "ok" ? null : `${id} fix.` })),
});
const proven = (): WizardState => {
  let s = applyWizard(applyWizard(applyWizard(initialWizard(), { type: "next" }), { type: "skip" }), { type: "choose_agent", id: "a" });
  s = applyWizard(applyWizard(s, { type: "next" }), { type: "proof_result", id: "a", ok: true });
  return s;
};

test("short, complete in EN and PL, same cards in both", () => {
  for (const lang of ["en", "pl"] as const) {
    for (const t of tourText(lang)) {
      expect(t.title.length).toBeGreaterThan(3);
      expect(t.body.length).toBeGreaterThan(20);
      expect(t.body.length).toBeLessThanOrEqual(160);
      expect(t.body).not.toContain("—");
    }
  }
  expect(tourText("en")).not.toEqual(tourText("pl"));
  const en = buildGuide("en"), pl = buildGuide("pl");
  expect(en.cards.map(c => c.id)).toEqual(TOUR_IDS);
  expect(pl.cards.map(c => c.id)).toEqual(TOUR_IDS);
  expect(TOUR_IDS.length).toBeLessThanOrEqual(5);
  expect(en.fixes).toBe(0);
});

test("fix-first cards: failed before warnings, capped at three, healthy state has none", () => {
  expect(buildGuide("en", { wizard: proven(), doctor: report([["runtime", "ok"], ["sandbox", "ok"]]) }).fixes).toBe(0);
  const g = buildGuide("en", { wizard: proven(), doctor: report([["secrets", "degraded"], ["sandbox", "failed"], ["updater", "degraded"], ["data", "failed"]]) });
  expect(g.fixes).toBe(3);
  expect(g.cards.slice(0, 3).map(c => c.id)).toEqual(["fix-sandbox", "fix-data", "fix-secrets"]);
  expect(g.cards[0]).toMatchObject({ kind: "fix", title: "Fix first: SANDBOX", body: "sandbox detail. sandbox fix.", path: "/api/setup/doctor" });
  expect(g.cards.slice(3).map(c => c.id)).toEqual(TOUR_IDS);
  expect(buildGuide("pl", { doctor: report([["agents", "failed"]]) }).cards[0]).toMatchObject({ title: "Najpierw napraw: Agenci", path: "/api/connectors" });
});

test("an unproven agent gives one setup card, not a duplicate agents warning", () => {
  const g = buildGuide("en", { wizard: initialWizard(), doctor: report([["agents", "degraded"]]) });
  expect(g.cards.filter(c => c.kind === "fix").map(c => c.id)).toEqual(["fix-setup"]);
  expect(g.cards[0]!.path).toBe("/api/setup/state");
  // A hard agent failure still shows, next to the setup card.
  expect(buildGuide("en", { wizard: initialWizard(), doctor: report([["agents", "failed"]]) }).cards.slice(0, 2).map(c => c.id)).toEqual(["fix-setup", "fix-agents"]);
});

test("API serves the guide in the wizard's language, honours ?lang, rejects others and agents", async () => {
  const reg = new ConnectorRegistry({ adapters: [], routing: { filePath: join(dir, "routing.json") } });
  const api = createSetupApi({ stateFile: join(dir, "setup.json"), registry: reg, doctor: { dataDir: dir, registry: reg }, authorize: r => r.headers.get("x-caesar-role") !== "agent" });
  const get = async (path: string, headers: Record<string, string> = {}) => { const r = (await api(new Request(`http://127.0.0.1/api/setup${path}`, { headers })))!; return { status: r.status, body: await r.json() as any }; };
  const post = (action: unknown) => api(new Request("http://127.0.0.1/api/setup/wizard", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) }));
  const en = await get("/guide");
  expect(en.body.guide.lang).toBe("en");
  expect(en.body.guide.cards[0].id).toBe("fix-setup"); // fresh install: no agent yet
  expect(en.body.guide.cards.map((c: { id: string }) => c.id)).toContain("fix-agents"); // no agents at all is a failure
  await post({ type: "next" });
  await post({ type: "set_language", lang: "pl" });
  expect((await get("/guide")).body.guide.cards.at(-1).title).toBe("Coś nie działa? Uruchom doktora");
  expect((await get("/guide?lang=en")).body.guide.lang).toBe("en");
  expect((await get("/guide?lang=de")).status).toBe(400);
  expect((await get("/guide", { "x-caesar-role": "agent" })).status).toBe(403);
});

test("every guide link is a real GET route in the shell server", async () => {
  const { createShellServer } = await import("../../shell-screen/src/index.ts");
  const server = await createShellServer({ stateFile: join(dir, "state.json"), host: "127.0.0.1", port: 0, connectors: [], secretsKeyring: false });
  try {
    for (const [name, path] of Object.entries(GUIDE_LINKS)) {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`);
      expect({ name, status: res.status }).toEqual({ name, status: 200 });
    }
  } finally { await server.close(); }
}, 30_000);

test("Polish fix cards carry no English from the doctor; English ones keep the doctor's detail", async () => {
  // A real doctor run with every check failing or warning.
  const reg = new ConnectorRegistry({ adapters: [], routing: { filePath: join(dir, "routing.json") } });
  const failing = await runDoctor({
    dataDir: join(dir, "missing\0bad"), registry: reg, bunVersion: "0.9.0",
    secrets: { status: () => ({ backend: "file", fallback: true, reason: "keyring_unavailable" }) },
    sandbox: { checkAvailable: async () => "bubblewrap (bwrap) is not installed" },
    updater: { readBuildStamp: async () => ({ state: "updating", version: "2.0.0", reason: "Updating from 1.0.0 to 2.0.0" }) },
  });
  const bad = failing.checks.filter(c => c.status !== "ok");
  expect(bad.map(c => c.id).sort()).toEqual(Object.keys(PL_CHECKS).sort()); // every doctor check has Polish text
  const english = bad.flatMap(c => [c.label, c.detail, c.fix ?? ""]).filter(Boolean);
  for (const c of bad) {
    // One check per guide so the cap of three does not hide any.
    const one = { ...failing, checks: [c] };
    const pl = buildGuide("pl", { doctor: one }).cards[0]!;
    const en = buildGuide("en", { doctor: one }).cards[0]!;
    expect(pl.id).toBe(`fix-${c.id}`);
    for (const s of english) {
      expect(pl.title).not.toContain(s);
      expect(pl.body).not.toContain(s);
    }
    expect(pl.title.startsWith("Najpierw napraw: ")).toBe(true);
    expect(pl.body).toBe(PL_CHECKS[c.id]![c.status as "failed" | "degraded"]);
    expect(en.body).toBe(c.fix ? `${c.detail} ${c.fix}` : c.detail);
  }
  // A check the table does not know still gets Polish, not the doctor's English.
  const unknown = buildGuide("pl", { doctor: report([["future", "failed"]]) }).cards[0]!;
  expect(unknown).toMatchObject({ title: "Najpierw napraw: kontrola systemu", path: "/api/setup/doctor" });
  expect(unknown.body).not.toContain("future");
});

test("Polish fix text is complete and plain for both statuses", () => {
  for (const [id, t] of Object.entries(PL_CHECKS)) {
    for (const text of [t.label, t.failed, t.degraded]) {
      expect({ id, empty: text.trim().length === 0 }).toEqual({ id, empty: false });
      expect(text).not.toContain("—");
    }
    expect(t.failed).not.toBe(t.degraded);
  }
});
