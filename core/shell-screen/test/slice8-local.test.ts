import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

describe("Slice 8 shell integration (caesar-desktop + caesar-engines + voice + media + integrations)", () => {
  test("wires owner-only Desktop, CUA, Engines, Voice, Media & Integrations APIs, not_connected defaults, UI tabs, and module disable gates", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s8-shell-"));
    server = await createShellServer({
      stateFile: join(dir, "state.json"),
      secretsKeyring: false,
      host: "127.0.0.1",
      port: 0,
    });
    const base = `http://127.0.0.1:${server.port}`;

    // 1. UI includes pure CAESAR Desktop & Engines tabs and panes
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="deskTabDesktop"');
    expect(html).toContain('id="deskDesktopPane"');
    expect(html).toContain('id="deskTabEngines"');
    expect(html).toContain('id="deskEnginesPane"');

    // 2. Agent requests are refused with 403 owner_only
    expect((await fetch(`${base}/api/desktop`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    expect((await fetch(`${base}/api/desktop/cua`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    expect((await fetch(`${base}/api/desktop/cua/enable`, { method: "POST", headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    expect((await fetch(`${base}/api/desktop/cua/stop`, { method: "POST", headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    expect((await fetch(`${base}/api/engines`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);

    // 3. Caesar Desktop defaults: capture paused (opt-in), drivers not_connected, CUA disabled by default
    const d0 = (await (await fetch(`${base}/api/desktop`)).json()) as any;
    expect(d0.ok).toBe(true);
    expect(d0.memory.paused).toBe(true);
    expect(d0.memory.driverStatus).toBe("not_connected");
    expect(d0.clipboard.driverStatus).toBe("not_connected");
    expect(d0.scribe.modelConnected).toBe(false);
    expect(d0.cua.enabled).toBe(false);

    // CUA owner-only status -> enable -> emergency stop
    const cua0 = (await (await fetch(`${base}/api/desktop/cua`)).json()) as any;
    expect(cua0.ok).toBe(true);
    expect(cua0.cua.enabled).toBe(false);
    const cuaEn = (await (
      await fetch(`${base}/api/desktop/cua/enable`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      })
    ).json()) as any;
    expect(cuaEn.ok).toBe(true);
    expect(cuaEn.cua.enabled).toBe(true);
    const cuaStop = (await (
      await fetch(`${base}/api/desktop/cua/stop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "test stop" }),
      })
    ).json()) as any;
    expect(cuaStop.ok).toBe(true);
    expect(cuaStop.stopped).toBe(true);
    expect(cuaStop.cua.enabled).toBe(false);
    expect(cuaStop.cua.aborted).toBe(true);

    // Unpause -> ingest admitted event -> universal search finds it
    await fetch(`${base}/api/desktop/memory/pause`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paused: false }),
    });
    const ingested = await fetch(`${base}/api/desktop/memory/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ appName: "Editor", windowTitle: "budget.md", summary: "Reviewed quarterly invoice", entities: ["Alex"] }),
    });
    expect(ingested.status).toBe(201);
    const searchRes = (await (await fetch(`${base}/api/desktop/search?q=finance`)).json()) as any;
    expect(searchRes.results.length).toBeGreaterThan(0);

    // Offline Scribe check works; translate without local model returns 503 model_not_connected
    const scribeCheck = (await (
      await fetch(`${base}/api/desktop/scribe/check`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Check teh draft" }),
      })
    ).json()) as any;
    expect(scribeCheck.suggestions.length).toBeGreaterThan(0);
    expect(
      (
        await fetch(`${base}/api/desktop/scribe/transform`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "Hello", mode: "translate", targetLang: "pl" }),
        })
      ).status,
    ).toBe(503);

    // Clipboard blocks secrets & stores normal text
    const secClip = (await (
      await fetch(`${base}/api/desktop/clipboard`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "sk-1234567890abcdef1234567890", sourceApp: "Terminal" }),
      })
    ).json()) as any;
    expect(secClip.stored).toBe(false);
    expect(secClip.reason).toBe("secret_detected");

    // 4. Caesar Engines: all drivers not_connected, AGPL-3.0-or-later compliant, zero Pro gating, secret-scrubbed activity log
    const e0 = (await (await fetch(`${base}/api/engines`)).json()) as any;
    expect(e0.ok).toBe(true);
    expect(e0.engines.engines.every((e: any) => e.state === "not_connected")).toBe(true);
    expect(e0.license.productLicense).toBe("AGPL-3.0-or-later");
    expect(e0.license.proGating).toBe(false);
    expect(e0.license.compliant).toBe(true);

    const actRes = (await (
      await fetch(`${base}/api/engines/activity`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          agentId: "hermes",
          action: "draft",
          summary: "Avoid leaking sk-1234567890abcdef1234567890",
        }),
      })
    ).json()) as any;
    expect(actRes.record.summary).not.toContain("sk-1234567890abcdef1234567890");

    // B-156 zero-ad privacy check
    const privRes = (await (
      await fetch(`${base}/api/engines/privacy-check`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ urls: ["https://doubleclick.net/ad"] }),
      })
    ).json()) as any;
    expect(privRes.gate.passed).toBe(false);

    // 5. Caesar Voice, Media, and Integrations: owner-only, off/not_connected by default, preview & confirmation flows
    expect(html).toContain('id="deskTabVoice"');
    expect(html).toContain('id="deskTabMedia"');
    expect(html).toContain('id="deskTabIntegrations"');
    expect((await fetch(`${base}/api/voice`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    expect((await fetch(`${base}/api/media`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    expect((await fetch(`${base}/api/integrations`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);

    const v0 = (await (await fetch(`${base}/api/voice`)).json()) as any;
    expect(v0.ok).toBe(true);
    expect(v0.status.enabled).toBe(false);
    expect(v0.status.recognizer).toBe("not_connected");

    const m0 = (await (await fetch(`${base}/api/media`)).json()) as any;
    expect(m0.ok).toBe(true);
    expect(m0.status.executor).toBe("not_connected");
    const mPrev = (await (
      await fetch(`${base}/api/media/preview`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Harbour",
          script: "A cliff at dusk.\nNarration: She lights the lamp.",
          character: { name: "Mira", look: "yellow raincoat" },
        }),
      })
    ).json()) as any;
    expect(mPrev.ok).toBe(true);
    expect(mPrev.preview.shotCount).toBe(1);

    const i0 = (await (await fetch(`${base}/api/integrations`)).json()) as any;
    expect(i0.ok).toBe(true);
    expect(i0.connections.every((c: any) => c.connected === false)).toBe(true);
    expect((await fetch(`${base}/api/integrations/google/mail`)).status).toBe(503);

    // 6. Disabling caesar-desktop returns 503 module_disabled cleanly
    await fetch(`${base}/api/modules/caesar-desktop/toggle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect((await fetch(`${base}/api/desktop`)).status).toBe(503);
  });
});
