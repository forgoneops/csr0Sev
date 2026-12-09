import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultsFor, detectSetup } from "../src/index.ts";

describe("Slice 5 setup detection", () => {
  test("detects only executable connector CLIs from PATH and maps available models", async () => {
    const root = await mkdtemp(join(tmpdir(), "caesar-setup-path-"));
    try {
      await mkdir(join(root, "bin"));
      for (const name of ["hermes", "claude"]) {
        const path = join(root, "bin", name);
        await writeFile(path, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      }
      const result = await detectSetup({ env: { PATH: join(root, "bin"), DISPLAY: ":1" }, platform: "linux", architecture: "x64" });
      expect(result.mode).toBe("local");
      expect(result.binaries).toEqual([
        expect.objectContaining({ name: "hermes", status: "available", path: join(root, "bin", "hermes") }),
        expect.objectContaining({ name: "claude", status: "available", path: join(root, "bin", "claude") }),
        expect.objectContaining({ name: "codex", status: "missing", path: null }),
        expect.objectContaining({ name: "agy", status: "missing", path: null }),
        expect.objectContaining({ name: "ollama", status: "missing", path: null }),
        expect.objectContaining({ name: "opencode", status: "missing", path: null }),
        expect.objectContaining({ name: "openbot", status: "missing", path: null }),
      ]);
      expect(result.models.find((model) => model.id === "hermes-caesar")).toMatchObject({ available: true, local: true });
      expect(result.models.find((model) => model.id === "claude-sonnet-4")).toMatchObject({ available: true, local: false });
      expect(result.models.find((model) => model.id === "gpt-5-codex")).toMatchObject({ available: false });
      expect(result.recommendedModel).toBe("hermes-caesar");
      expect(result.architecture).toBe("x64");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("detects ollama/openbot/opencode and falls back to first available when hermes is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "caesar-setup-fallback-"));
    try {
      await mkdir(join(root, "bin"));
      await writeFile(join(root, "bin", "ollama"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      await writeFile(join(root, "bin", "openbot"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      const result = await detectSetup({ env: { PATH: join(root, "bin"), DISPLAY: ":1" }, platform: "linux", architecture: "x64" });
      expect(result.binaries.find((b) => b.name === "hermes")?.status).toBe("missing");
      expect(result.binaries.find((b) => b.name === "ollama")?.status).toBe("available");
      expect(result.binaries.find((b) => b.name === "openbot")?.status).toBe("available");
      expect(result.recommendedConnector).toBe("ollama");
      expect(result.recommendedModel).toBe("llama3.3");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("classifies a headless Linux host as VPS and an explicit offline host as Offline", async () => {
    const vps = await detectSetup({ env: { PATH: "" }, platform: "linux", architecture: "arm64" });
    expect(vps.mode).toBe("vps");
    expect(vps.recommendedConnector).toBeNull();
    expect(vps.network).toBe("unknown");
    const offline = await detectSetup({ env: { PATH: "", CAESAR_OFFLINE: "1", WAYLAND_DISPLAY: "wayland-0" }, platform: "linux" });
    expect(offline.mode).toBe("offline");
    expect(offline.network).toBe("offline");
  });
});

describe("first-run defaults", () => {
  test("Local, VPS, and Offline keep external egress denied and require explicit connector selection", () => {
    const local = defaultsFor("local");
    const vps = defaultsFor("vps");
    const offline = defaultsFor("offline");
    expect(local).toMatchObject({ displayName: "Local", syncEnabled: true, externalEgress: "deny", preferredConnector: "hermes", requireExplicitConnectorSelection: true });
    expect(vps).toMatchObject({ displayName: "VPS", syncEnabled: true, externalEgress: "deny", preferredConnector: "codex", requireExplicitConnectorSelection: true });
    expect(offline).toMatchObject({ displayName: "Offline", syncEnabled: false, externalEgress: "deny", preferredConnector: "hermes", requireExplicitConnectorSelection: true });
  });
});
