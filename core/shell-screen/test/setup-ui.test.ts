import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnectorAdapter } from "../../connectors/src/index.ts";
import { createShellServer } from "../src/index.ts";

let dir = "";
let server: Awaited<ReturnType<typeof createShellServer>> | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

const stubHermes: ConnectorAdapter = {
  id: "hermes",
  label: "Caesar (Hermes)",
  protocol: "cli",
  scope: "local",
  minVersion: "1.0.0",
  capabilities: { streaming: true, tools: false, thinking: false, attachments: [] },
  crew: {
    id: "hermes",
    name: "Caesar",
    role: { en: "Primary", pl: "Główny" },
    monogram: "C",
    accent: "#175b45",
    defaultRoom: "lair",
  },
  egress: { host: "hermes.example.test", trigger: "connector:hermes" },
  async detect() {
    return {
      id: "hermes",
      installed: true,
      signedIn: true,
      proven: false,
      transportState: "ready",
      version: "1.0.0",
      minVersion: "1.0.0",
      detail: "ready",
      checkedAt: "2026-12-07T00:00:00Z",
    };
  },
  async models() {
    return [{ id: "hermes-1", label: "Hermes 1", provider: "Hermes", local: true, efforts: ["low", "medium"] }];
  },
  async *stream() {
    yield { type: "delta", text: "ready" };
    yield { type: "done" };
  },
};

describe("Slice 5 Setup Wizard UI & shell integration (A-001..A-006)", () => {
  test("serves non-blocking setup wizard markup and transpiled client wiring", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-setup-ui-"));
    server = await createShellServer({
      stateFile: join(dir, "state.json"),
      connectors: [stubHermes],
      secretsKeyring: false,
      host: "127.0.0.1",
      port: 0,
    });
    const base = `http://127.0.0.1:${server.port}`;

    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="setupBanner"');
    expect(html).toContain('id="setupWizard"');
    expect(html).toContain('id="openSetup"');
    expect(html).toContain('id="dismissSetup"');
    expect(html).toContain('id="setupBody"');
    expect(html).toContain('id="setupActions"');
    expect(html).toContain('id="setupDoctor"');

    const clientJs = await (await fetch(`${base}/src/client.js`)).text();
    expect(clientJs).toContain("/api/setup/state");
    expect(clientJs).toContain("data-setup-allow-host"); // blocked agents get an Allow button
    expect(clientJs).toContain("/api/egress/policy");
    expect(clientJs).toContain("/api/setup/wizard");
    expect(clientJs).toContain("/api/setup/detect");
    expect(clientJs).toContain("/api/setup/prove");
    expect(clientJs).toContain("/api/setup/hardware");
    expect(clientJs).toContain("/api/setup/doctor");
    expect(clientJs).toContain("/api/setup/guide?lang=");
    expect(clientJs).toContain("data-setup-guide");
    expect(clientJs).toContain("data-guide-link");
    expect(clientJs).toContain("data-guide-path");
    expect(clientJs).toContain("Quick guide");
    expect(clientJs).toContain("Krótki przewodnik");
    expect(clientJs).not.toContain("type SetupStep");
    expect(clientJs).not.toContain("type SetupGuide");
  });

  test("serves EN and PL short guide cards with live GET paths and real panel targets", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-setup-guide-ui-"));
    server = await createShellServer({
      stateFile: join(dir, "state.json"),
      connectors: [stubHermes],
      secretsKeyring: false,
      host: "127.0.0.1",
      port: 0,
    });
    const base = `http://127.0.0.1:${server.port}`;

    for (const lang of ["en", "pl"] as const) {
      const res = await fetch(`${base}/api/setup/guide?lang=${lang}`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        ok: boolean;
        guide: { lang: string; fixes: number; cards: Array<{ id: string; kind: string; title: string; body: string; link: string; path: string }> };
      };
      expect(data.ok).toBe(true);
      expect(data.guide.lang).toBe(lang);
      expect(data.guide.fixes).toBeGreaterThan(0);
      expect(data.guide.cards.some((c) => c.kind === "fix")).toBe(true);
      expect(data.guide.cards.filter((c) => c.kind === "tour").length).toBe(5);

      // Every guide card's path must resolve as a real 200 GET route on the shell server
      for (const card of data.guide.cards) {
        const targetRes = await fetch(`${base}${card.path}`);
        expect(targetRes.status).toBe(200);
      }
    }
  });

  test("walks all 6 wizard steps to finish with detection, proof, hardware fit, and reload persistence", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-setup-walk-"));
    const stateFile = join(dir, "state.json");
    server = await createShellServer({
      stateFile,
      connectors: [stubHermes],
      secretsKeyring: false,
      host: "127.0.0.1",
      port: 0,
    });
    await server.egressPolicy.setTarget("hermes.example.test", "connector:hermes", true);
    const base = `http://127.0.0.1:${server.port}/api/setup`;

    const post = async (path: string, body: unknown = {}) =>
      (await (
        await fetch(`${base}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json()) as any;

    // 1. welcome -> language
    const s1 = await post("/wizard", { action: { type: "next" } });
    expect(s1.state.step).toBe("language");

    // 2. language -> set pl -> agents
    const s2 = await post("/wizard", { action: { type: "set_language", lang: "pl" } });
    expect(s2.state.lang).toBe("pl");
    const s3 = await post("/wizard", { action: { type: "next" } });
    expect(s3.state.step).toBe("agents");

    // 3. detect & choose offered agent -> proof
    const det = await post("/detect");
    expect(det.offered).toEqual(["hermes"]);
    const chosen = await post("/wizard", { action: { type: "choose_agent", id: "hermes" } });
    expect(chosen.state.agent).toBe("hermes");
    const s4 = await post("/wizard", { action: { type: "next" } });
    expect(s4.state.step).toBe("proof");

    // 4. prove agent -> model
    const proved = await post("/prove", { connectorId: "hermes" });
    expect(proved.proof.ok).toBe(true);
    expect(proved.state.proven).toBe(true);
    const s5 = await post("/wizard", { action: { type: "next" } });
    expect(s5.state.step).toBe("model");

    // 5. hardware check -> finish
    const hw = await post("/hardware", { modelBytes: 4 * 1024 ** 3 });
    expect(["fits", "tight", "too_big"]).toContain(hw.report.fit);
    const s6 = await post("/wizard", { action: { type: "next" } });
    expect(s6.state.step).toBe("finish");
    expect(s6.summary.agentReady).toBe(true);

    // 6. finish persists across server restart
    const done = await post("/wizard", { action: { type: "finish" } });
    expect(done.state.completed).toBe(true);

    await server.close();
    server = await createShellServer({
      stateFile,
      connectors: [stubHermes],
      secretsKeyring: false,
      host: "127.0.0.1",
      port: 0,
    });
    const reloaded = (await (await fetch(`http://127.0.0.1:${server.port}/api/setup/state`)).json()) as any;
    expect(reloaded.state.completed).toBe(true);
    expect(reloaded.state.lang).toBe("pl");
    expect(reloaded.state.agent).toBe("hermes");
  });
});
