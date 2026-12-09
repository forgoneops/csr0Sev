import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CrewStore, ROSTER_END, ROSTER_START, syncRosterManagedBlock } from "../src/index.ts";

let dir = "";
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

describe("modules/caesar-crew (A-036..A-038, A-220)", () => {
  test("A-036 hires with clean memory, renames, retires without deleting, and restores with history intact", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-crew-"));
    const crew = new CrewStore({ filePath: join(dir, "crew.json") });

    const first = await crew.hire({ name: "Marcus", roleId: "builder", connectorId: "claude" });
    expect(first.memory).toEqual([]);
    expect(first.history).toEqual([]);
    expect(first.room).toBe("lair");

    await crew.recordMemory(first.id, "owned slice 6");
    await crew.rename(first.id, "Marcus Aurelius");
    const retired = await crew.retire(first.id);
    expect(retired?.status).toBe("retired");

    // Newly hired agent has clean memory (nothing inherited from retired agent)
    const fresh = await crew.hire({ name: "Livia", roleId: "reviewer", connectorId: "codex" });
    expect(fresh.memory).toEqual([]);
    expect(fresh.history).toEqual([]);

    // Restoring Marcus brings back full history and memory
    const restored = await crew.restore(first.id);
    expect(restored?.status).toBe("active");
    expect(restored?.memory).toEqual(["owned slice 6"]);
    expect(restored?.history.length).toBeGreaterThanOrEqual(4);
  });

  test("A-037 managed roster sync is idempotent and preserves owner edits outside the block", async () => {
    const crew = new CrewStore();
    const a = await crew.hire({ name: "Brutus", roleId: "operator", connectorId: "hermes" });
    const ownerPrompt = "# Custom Owner Rules\nNever delete backups.\n";
    const once = syncRosterManagedBlock(ownerPrompt, [a]);
    const twice = syncRosterManagedBlock(once, [a]);

    expect(twice).toBe(once);
    expect(twice.split(ROSTER_START).length - 1).toBe(1);
    expect(twice.split(ROSTER_END).length - 1).toBe(1);
    expect(twice).toContain("Never delete backups.");
    expect(twice).toContain("Brutus");
  });

  test("A-038 per-role skills return only that role's skills and explicit token total", async () => {
    const crew = new CrewStore();
    const reviewer = await crew.hire({ name: "Cato", roleId: "reviewer", connectorId: "codex" });
    const ctx = await crew.buildRoleTurnContext(reviewer.id);
    expect(ctx?.roleId).toBe("reviewer");
    expect(ctx?.skills.map((s) => s.id)).toEqual(["diff-audit"]);
    expect(ctx?.tokenTotal).toBe(150);
    expect(ctx?.budgetTokens).toBe(8000);
  });
});
