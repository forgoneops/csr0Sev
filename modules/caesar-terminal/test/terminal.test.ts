import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TerminalAccessError, TerminalManager } from "../src/index.ts";

let dir = "";
afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    dir = "";
  }
});

describe("modules/caesar-terminal (A-089, A-207, A-276)", () => {
  test("supports 3 placements (pane, side_dock, tab), survives hide/switch, and enforces bounded scrollback", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-term-"));
    const filePath = join(dir, "terminal.json");
    const term = new TerminalManager({ filePath, maxLines: 5, maxBytes: 120 });

    const s0 = await term.getState("owner");
    const mainId = s0.sessions[0]!.id;

    // Write 10 lines -> bounded to maxLines=5
    await term.appendOutput("owner", mainId, Array.from({ length: 10 }, (_, i) => `line-${i}`).join("\n"));

    // Switch through all 3 placements and hide/unhide -> output survives
    await term.setPlacement("owner", "side_dock");
    await term.setHidden("owner", true);
    await term.setPlacement("owner", "tab");
    await term.setPlacement("owner", "pane");

    const after = await term.getState("owner");
    expect(after.placement).toBe("pane");
    expect(after.hidden).toBe(false);
    expect(after.sessions[0]!.lines.length).toBeLessThanOrEqual(5);
    expect(after.sessions[0]!.lines.at(-1)).toBe("line-9");
    expect(after.sessions[0]!.totalBytes).toBeLessThanOrEqual(120);
  });

  test("A-207 supports 4-way split, resize, saved layouts, reload persistence, and one clear exitSplit()", async () => {
    dir = await mkdtemp(join(tmpdir(), "caesar-term-split-"));
    const filePath = join(dir, "terminal.json");
    const term = new TerminalManager({ filePath });

    const split4 = await term.setSplit("owner", 4);
    expect(split4.split).toBe(4);
    expect(split4.paneSessionIds).toHaveLength(4);
    expect(split4.ratios).toHaveLength(4);

    const resized = await term.resizeSplit("owner", 0, 10);
    expect(resized.ratios[0]).toBeGreaterThan(resized.ratios[1]!);

    await term.saveLayout("owner", "quad-dev");
    const exited = await term.exitSplit("owner");
    expect(exited.split).toBe(1);
    expect(exited.paneSessionIds).toHaveLength(1);

    // Reload from disk and restore saved 4-way layout
    const reloaded = new TerminalManager({ filePath });
    const restored = await reloaded.loadLayout("owner", "quad-dev");
    expect(restored?.split).toBe(4);
    expect(restored?.paneSessionIds).toHaveLength(4);
  });

  test("A-276 is strictly owner-only and never open to agents", async () => {
    const term = new TerminalManager();
    await expect(term.getState("agent")).rejects.toBeInstanceOf(TerminalAccessError);
    await expect(term.setPlacement("agent", "side_dock")).rejects.toBeInstanceOf(TerminalAccessError);
    await expect(term.setSplit("agent", 2)).rejects.toBeInstanceOf(TerminalAccessError);
    await expect(term.appendOutput("agent", "term-main", "rm -rf /")).rejects.toBeInstanceOf(TerminalAccessError);
  });
});
