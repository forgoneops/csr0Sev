import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_SLICE6_MODULE_IDS, ModuleHost, registerBuiltinSlice6Modules } from "../src/index.ts";

let dir = "";
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

describe("core/modules Slice 6 built-in registration (all 6 modules)", () => {
  test("installs board, crew, terminal, widgets, marketplace, and devices with sha256 + subprocess smoke test and invokes each", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s6-modhost-"));
    const host = new ModuleHost({ stateFile: join(dir, "modules.json") });

    const first = await registerBuiltinSlice6Modules(host);
    expect(first.map((r) => r.id)).toEqual([...BUILTIN_SLICE6_MODULE_IDS]);
    expect(first.every((r) => r.ok)).toBe(true);

    // Idempotent second call
    const second = await registerBuiltinSlice6Modules(host);
    expect(second.every((r) => r.ok && r.alreadyInstalled)).toBe(true);

    // Invoke each of the 6 modules inside the subprocess sandbox
    for (const id of ["caesar-board", "caesar-crew", "caesar-terminal"] as const) {
      expect(await host.invoke(id, "ping", null, "ui:panel")).toEqual({ ok: true, result: { module: id, ok: true } });
    }
    const widgetsRes = await host.invoke("caesar-widgets", "catalog", { lang: "en" }, "ui:panel");
    expect(widgetsRes.ok).toBe(true);
    if (widgetsRes.ok) expect(Array.isArray(widgetsRes.result)).toBe(true);

    const marketRes = await host.invoke("caesar-marketplace", "contract", {}, "ui:panel");
    expect(marketRes.ok).toBe(true);
    if (marketRes.ok) expect((marketRes.result as { module: string }).module).toBe("caesar-marketplace");

    const devicesRes = await host.invoke("caesar.devices", "describe", {}, "ui:panel");
    expect(devicesRes).toEqual({
      ok: true,
      result: { ok: true, categories: ["chats", "projects", "documents", "model-settings", "task-runs"] },
    });
  });
});
