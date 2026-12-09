import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainCurator, BrainGuard, BrainVault } from "../src/index.ts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

const setup = async () => {
  const root = await mkdtemp(join(tmpdir(), "brain-curator-"));
  dirs.push(root);
  // Real-time base: note mtimes come from the filesystem, so the fake clock must start near now.
  let offset = 0;
  const clock = () => new Date(Date.now() + offset);
  const vault = new BrainVault({ root, clock });
  await vault.init();
  const guard = new BrainGuard(vault, clock);
  await guard.setAccess([{ name: "curator", read: ["**"], write: [] }]);
  await vault.write("notes/one.md", "# One\n\n#project #work\n");
  await vault.write("notes/two.md", "# Two\n\n#project #work\n");
  await vault.write("notes/three.md", "# Three\n\n#project #work\n");
  return { root, vault, guard, curator: new BrainCurator(vault, guard, clock), advance: (m: number) => { offset += m * 60_000; } };
};

describe("B-041 curator proposes only, behind a gate", () => {
  test("below the gate nothing runs", async () => {
    const { curator } = await setup();
    const result = await curator.scan();
    expect(result.ran).toBe(false);
    expect(result.reason).toBe("not_quiet");
    expect(await curator.guard.listProposals()).toHaveLength(0);
  });

  test("above the gate only proposals are written, never a note", async () => {
    const { vault, curator, advance } = await setup();
    const before = (await vault.read("notes/one.md"))!.content;
    advance(30);
    const result = await curator.scan();
    expect(result.ran).toBe(true);
    expect(result.proposals.length).toBeGreaterThan(0);
    expect(result.proposals.every(p => p.status === "pending" && p.agent === "curator")).toBe(true);
    expect((await vault.read("notes/one.md"))!.content).toBe(before);
  });

  test("too few changes keeps it idle", async () => {
    const { root, curator, advance } = await setup();
    await writeFile(join(root, ".brain", "curator.json"), JSON.stringify({ lastScan: "2026-12-07T09:59:00.000Z", dismissed: [], config: { quietMinutes: 15, minChanged: 99, maxProposals: 5 } }));
    advance(60);
    const result = await curator.scan();
    expect(result.ran).toBe(false);
    expect(result.reason).toBe("too_few_changes");
  });
});
