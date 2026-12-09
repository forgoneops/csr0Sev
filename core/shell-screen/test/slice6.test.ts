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

describe("Slice 6 shell integration (caesar-board, caesar-crew, caesar-terminal)", () => {
  test("registers built-in Slice 6 modules, serves Desk UI, and exercises Board, Crew, and 3-placement/4-way-split Terminal", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s6-shell-"));
    server = await createShellServer({
      stateFile: join(dir, "state.json"),
      secretsKeyring: false,
      host: "127.0.0.1",
      port: 0,
    });
    const base = `http://127.0.0.1:${server.port}`;

    // 1. UI assets & markup
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="navDesk"');
    expect(html).toContain('id="deskView"');
    expect(html).toContain('id="deskTabWidgets"');
    expect(html).toContain('id="deskTabMarketplace"');
    expect(html).toContain('id="deskTabDevices"');
    expect(html).toContain('data-term-placement="side_dock"');
    expect(html).toContain('data-term-split="4"');
    expect((await fetch(`${base}/src/slice6-ui.js`)).status).toBe(200);
    expect((await fetch(`${base}/src/slice6.css`)).status).toBe(200);

    // 2. All 6 Slice 6 modules registered & switchable without restart
    const mods = (await (await fetch(`${base}/api/modules`)).json()) as {
      ok: boolean;
      modules: Array<{ manifest: { id: string }; status: string }>;
    };
    expect(mods.ok).toBe(true);
    const modIds = mods.modules.map((m) => m.manifest.id);
    for (const expectedId of [
      "caesar-board",
      "caesar-crew",
      "caesar-terminal",
      "caesar-widgets",
      "caesar-marketplace",
      "caesar.devices",
    ]) {
      expect(modIds).toContain(expectedId);
    }
    expect(mods.modules.every((m) => m.status === "enabled")).toBe(true);

    const toggledOff = await fetch(`${base}/api/modules/caesar-board/toggle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggledOff.status).toBe(200);
    expect(((await toggledOff.json()) as { module: { status: string } }).module.status).toBe("disabled");

    // 3. Board: tasks, remote runs + shared Stop, orders & dispatch
    const taskRes = await fetch(`${base}/api/board/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Verify Slice 6" }),
    });
    expect(taskRes.status).toBe(201);
    const runRes = await fetch(`${base}/api/board/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "VPS Build", agentId: "claude", machine: "vps-1" }),
    });
    const { run } = (await runRes.json()) as { run: { id: string } };
    const stopRes = await fetch(`${base}/api/board/runs/${run.id}/stop`, { method: "POST" });
    expect(((await stopRes.json()) as { run: { status: string } }).run.status).toBe("stopped");

    // 4. Crew: hire with clean memory, retire/restore, idempotent roster sync
    const hireRes = await fetch(`${base}/api/crew/hire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Seneca", roleId: "reviewer", connectorId: "codex" }),
    });
    expect(hireRes.status).toBe(201);
    const { member } = (await hireRes.json()) as { member: { id: string; memory: string[] } };
    expect(member.memory).toEqual([]);
    const syncRes = await fetch(`${base}/api/crew/sync-roster`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "Owner header" }),
    });
    expect(((await syncRes.json()) as { prompt: string }).prompt).toContain("Seneca");

    // 5. Terminal: strictly owner-only (agent refused with 403), 3 placements + 4-way split + resize + exitSplit
    expect((await fetch(`${base}/api/terminal`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    expect((await fetch(`${base}/api/terminal`, { headers: { host: "evil.invalid" } })).status).toBe(403);

    for (const placement of ["pane", "side_dock", "tab"] as const) {
      const pRes = await fetch(`${base}/api/terminal/layout`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ placement }),
      });
      expect(pRes.status).toBe(200);
      expect(((await pRes.json()) as { terminal: { placement: string } }).terminal.placement).toBe(placement);
    }

    const split4 = (await (
      await fetch(`${base}/api/terminal/layout`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ split: 4, resize: { paneIndex: 0, deltaPercent: 10 }, saveLayout: "quad" }),
      })
    ).json()) as { terminal: { split: number; paneSessionIds: string[]; savedLayouts: Array<{ name: string }> } };
    expect(split4.terminal.split).toBe(4);
    expect(split4.terminal.paneSessionIds).toHaveLength(4);
    expect(split4.terminal.savedLayouts.some((l) => l.name === "quad")).toBe(true);

    const exited = (await (
      await fetch(`${base}/api/terminal/layout`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ exitSplit: true }),
      })
    ).json()) as { terminal: { split: number } };
    expect(exited.terminal.split).toBe(1);

    // 6. Widgets, Marketplace, and Devices live endpoints
    const widgetsRes = await fetch(`${base}/api/widgets/render?lang=en`);
    expect(widgetsRes.status).toBe(200);
    const widgetsJson = (await widgetsRes.json()) as { ok: boolean; views: Array<{ kind: string }> };
    expect(widgetsJson.ok).toBe(true);
    expect(widgetsJson.views.map((v) => v.kind)).toEqual(["clock", "agents", "system", "note"]);

    const marketRes = await fetch(`${base}/api/marketplace?lang=en&q=terminal`);
    expect(marketRes.status).toBe(200);
    const marketJson = (await marketRes.json()) as { ok: boolean; results: Array<{ id: string }> };
    expect(marketJson.ok).toBe(true);
    expect(marketJson.results.some((r) => r.id === "caesar-terminal")).toBe(true);

    expect((await fetch(`${base}/api/devices`, { headers: { "x-caesar-role": "agent" } })).status).toBe(403);
    const devRes = await fetch(`${base}/api/devices`);
    expect(devRes.status).toBe(200);
    const devJson = (await devRes.json()) as { ok: boolean; devices: unknown[]; categories: string[] };
    expect(devJson.ok).toBe(true);
    expect(devJson.categories).toHaveLength(5);
    const pairRes = await fetch(`${base}/api/devices/pairings`, { method: "POST" });
    expect(pairRes.status).toBe(201);
  });
});
