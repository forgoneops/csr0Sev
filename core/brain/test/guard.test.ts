import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainVault, BrainGuard, lineDiff } from "../src/index.ts";

const dirs: string[] = [];
const setup = async () => {
  const root = await mkdtemp(join(tmpdir(), "brain-guard-"));
  dirs.push(root);
  let now = new Date("2026-12-07T10:00:00.000Z");
  const clock = () => now;
  const vault = new BrainVault({ root, clock });
  await vault.init();
  const guard = new BrainGuard(vault, clock);
  await guard.setAccess([
    { name: "hermes", read: ["notes/**"], write: [] },
    { name: "codex", read: ["**"], write: ["agents/codex/**"] },
  ]);
  await vault.write("notes/owner.md", "# Owner\n\nowner text\n");
  return { root, vault, guard, advance: (minutes: number) => { now = new Date(now.getTime() + minutes * 60_000); }, clock };
};
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe("B-031 owner notes and proposals", () => {
  test("an agent write to an owner note is refused and a proposal carries a diff", async () => {
    const { guard } = await setup();
    expect(await guard.canWrite("hermes", "notes/owner.md")).toBe(false);
    expect(await guard.canWrite("hermes", "Inbox/drop.md")).toBe(true);
    const proposal = await guard.propose("hermes", "notes/owner.md", "# Owner\n\nowner text changed\n");
    expect(proposal.status).toBe("pending");
    expect(proposal.baseHash).toHaveLength(64);
    expect(proposal.diff).toContain("+owner text changed");
    expect(proposal.diff).toContain("-owner text");
    expect(await guard.listProposals("pending")).toHaveLength(1);
  });

  test("an unlisted agent is denied reads and proposals", async () => {
    const { guard } = await setup();
    expect(await guard.canRead("stranger", "notes/owner.md")).toBe(false);
    await expect(guard.propose("stranger", "notes/owner.md", "x\n")).rejects.toMatchObject({ code: "denied" });
  });

  test("lineDiff is a plain line diff", () => {
    expect(lineDiff("a\nb\n", "a\nc\n").split("\n").slice(0, 3)).toEqual([" a", "-b", "+c"]);
  });
});

describe("B-032 conflict-safe accept", () => {
  test("accept applies while the base hash matches", async () => {
    const { vault, guard } = await setup();
    const proposal = await guard.propose("hermes", "notes/owner.md", "# Owner\n\nnew text\n");
    const result = await guard.accept(proposal.id);
    expect(result.applied).toBe(true);
    expect((await vault.read("notes/owner.md"))!.content).toBe("# Owner\n\nnew text\n");
    expect((await guard.listProposals("accepted"))).toHaveLength(1);
  });

  test("accept after the note changed marks a conflict and applies nothing", async () => {
    const { vault, guard } = await setup();
    const proposal = await guard.propose("hermes", "notes/owner.md", "# Owner\n\nagent text\n");
    await vault.write("notes/owner.md", "# Owner\n\nowner edited meanwhile\n");
    const result = await guard.accept(proposal.id);
    expect(result.applied).toBe(false);
    expect(result.proposal.status).toBe("conflict");
    expect((await vault.read("notes/owner.md"))!.content).toContain("owner edited meanwhile");
    await expect(guard.accept(proposal.id)).rejects.toMatchObject({ code: "invalid_request" });
  });

  test("reject keeps the note untouched", async () => {
    const { vault, guard } = await setup();
    const proposal = await guard.propose("hermes", "notes/owner.md", "changed\n");
    await guard.reject(proposal.id);
    expect((await vault.read("notes/owner.md"))!.content).toContain("owner text");
  });
});

describe("B-033 expiring grants, fail closed", () => {
  test("a granted edit works until it expires", async () => {
    const { guard, advance } = await setup();
    await guard.grant({ agent: "hermes", note: "notes/owner.md", minutes: 30 });
    expect(await guard.canWrite("hermes", "notes/owner.md")).toBe(true);
    advance(31);
    expect(await guard.canWrite("hermes", "notes/owner.md")).toBe(false);
    const listed = await guard.listGrants();
    expect(listed.grants[0]!.expired).toBe(true);
  });

  test("a broken grants file grants nothing", async () => {
    const { root, guard } = await setup();
    await guard.grant({ agent: "hermes", note: "notes/owner.md", minutes: 30 });
    expect(await guard.canWrite("hermes", "notes/owner.md")).toBe(true);
    await writeFile(join(root, ".brain", "grants.json"), "{not json");
    expect(await guard.activeGrants()).toEqual([]);
    expect(await guard.canWrite("hermes", "notes/owner.md")).toBe(false);
  });

  test("a forged grant signature grants nothing", async () => {
    const { root, guard } = await setup();
    const grant = await guard.grant({ agent: "hermes", note: "notes/owner.md", minutes: 30 });
    const forged = { grants: [{ ...grant, signature: "0".repeat(64) }] };
    await writeFile(join(root, ".brain", "grants.json"), JSON.stringify(forged));
    expect(await guard.canWrite("hermes", "notes/owner.md")).toBe(false);
  });

  test("grant minutes are validated", async () => {
    const { guard } = await setup();
    await expect(guard.grant({ agent: "hermes", note: "notes/owner.md", minutes: 0 })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(guard.grant({ agent: "hermes", note: "notes/missing.md", minutes: 5 })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("B-034 per-agent policy", () => {
  test("write patterns are honoured and a broken policy blocks everyone", async () => {
    const { root, guard } = await setup();
    expect(await guard.canWrite("codex", "agents/codex/note.md")).toBe(true);
    expect(await guard.canWrite("codex", "notes/owner.md")).toBe(false);
    expect(await guard.canRead("codex", "notes/owner.md")).toBe(true);
    await writeFile(join(root, ".brain", "agents.json"), "{broken");
    expect((await guard.access()).ok).toBe(false);
    expect(await guard.canRead("codex", "notes/owner.md")).toBe(false);
    expect(await guard.canWrite("codex", "agents/codex/note.md")).toBe(false);
  });
});
