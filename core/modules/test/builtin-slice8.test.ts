import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_SLICE8_MODULE_IDS, ModuleHost, registerBuiltinSlice8Modules } from "../src/index.ts";

let dir = "";
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

describe("core/modules Slice 8 built-in registration (caesar-desktop + caesar-engines + present peers)", () => {
  test("installs Slice 8 modules with sha256 + OS sandbox smoke test and invokes caesar-desktop & caesar-engines", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-s8-modhost-"));
    const host = new ModuleHost({ stateFile: join(dir, "modules.json") });

    const first = await registerBuiltinSlice8Modules(host);
    for (const id of BUILTIN_SLICE8_MODULE_IDS) {
      expect(first.some((r) => r.id === id && r.ok)).toBe(true);
    }
    expect(first.every((r) => r.ok)).toBe(true);

    // Idempotent second call
    const second = await registerBuiltinSlice8Modules(host);
    expect(second.every((r) => r.ok && r.alreadyInstalled)).toBe(true);

    // Sandbox invoke: caesar-desktop
    expect(await host.invoke("caesar-desktop", "ping", null, "ui:panel")).toEqual({
      ok: true,
      result: { module: "caesar-desktop", ok: true },
    });
    const scribe = await host.invoke("caesar-desktop", "scribe_check", { text: "Fix teh typo" }, "ui:panel");
    expect(scribe.ok).toBe(true);
    if (scribe.ok) expect((scribe.result as { suggestions: unknown[] }).suggestions.length).toBeGreaterThan(0);

    // Sandbox invoke: caesar-engines
    expect(await host.invoke("caesar-engines", "ping", null, "ui:panel")).toEqual({
      ok: true,
      result: { module: "caesar-engines", ok: true },
    });
    const gate = await host.invoke(
      "caesar-engines",
      "privacy_gate",
      { urls: ["https://ads.facebook.com/pixel"] },
      "ui:panel",
    );
    expect(gate.ok).toBe(true);
    if (gate.ok) expect((gate.result as { passed: boolean }).passed).toBe(false);
  });
});
