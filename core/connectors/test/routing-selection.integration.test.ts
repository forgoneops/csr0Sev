import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RoutingStore } from "../src/routing.ts";

let tempDir = "";

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

describe("Slice 2 routing selection integration (A-015, A-032..A-034)", () => {
  test("reloads machine routing and skips a dropped preferred connector", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "caesar-slice2-route-"));
    const routingPath = join(tempDir, "routing.json");
    const hostConfigPath = join(tempDir, "host-config.json");
    const originalHostConfig = '{"provider":"host-owned","unchanged":true}\n';
    await Bun.write(hostConfigPath, originalHostConfig);

    const store = new RoutingStore({ filePath: routingPath });
    await store.upsertCategory({
      id: "coding",
      label: "Coding",
      chain: [
        { connectorId: "codex", modelId: "gpt-5-codex" },
        { connectorId: "hermes", modelId: "hermes-caesar" },
      ],
    });

    // A fresh instance proves the category is persisted, not just held in memory.
    const reloaded = new RoutingStore({ filePath: routingPath });
    await reloaded.load();
    const route = await reloaded.prepareRoute({
      category: "coding",
      preferredConnectorId: "codex",
      preferredModelId: "gpt-5-codex",
      availableConnectors: new Set(["hermes"]),
    });

    // A-015: a selected model/connector that has disappeared must not be sent.
    // The configured fallback remains eligible and the record stays preparatory.
    expect(route.connectorId).toBe("hermes");
    expect(route.modelId).toBe("hermes-caesar");
    expect(route.status).toBe("prepared");
    expect(route.reason).not.toContain("codex");

    // A-034: routing changes belong to our store, never the host config.
    expect(await readFile(hostConfigPath, "utf8")).toBe(originalHostConfig);
    expect(JSON.parse(await readFile(routingPath, "utf8")).categories.coding.chain).toHaveLength(2);
  });
});
