import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainCurator, BrainGuard, BrainSync, BrainVault, WriteQueue, createBrainApi, syncAdditive } from "../../../core/brain/src/index.ts";

const roots: string[] = [];
let now = new Date("2026-12-07T10:00:00.000Z");
const clock = () => new Date(now);
async function root(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), `slice3-${prefix}-`));
  roots.push(path);
  return path;
}
afterEach(async () => {
  now = new Date("2026-12-07T10:00:00.000Z");
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});

async function apiFor(path: string) {
  const vault = new BrainVault({ root: path, clock });
  await vault.init();
  const guard = new BrainGuard(vault, clock);
  await guard.setAccess([{ name: "hermes", read: ["notes/**"], write: [] }]);
  const api = createBrainApi({ vault, guard, sync: new BrainSync(vault, clock), curator: new BrainCurator(vault, guard, clock) });
  const call = async (method: string, urlPath: string, body?: unknown, agent?: string) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (agent) headers["x-caesar-agent"] = agent;
    const response = await api(new Request(`http://local.test/api/brain${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    if (!response) throw new Error(`Brain API did not handle ${urlPath}`);
    return { status: response.status, data: await response.json() as any };
  };
  return { vault, guard, call };
}

describe("Slice 3 Brain integration contracts", () => {
  test("B-031 agent cannot overwrite an owner note; its proposal returns a diff without changing the note", async () => {
    const { vault, call } = await apiFor(await root("owner"));
    const original = "# Owner note\n\nKeep this text.\n";
    await vault.write("notes/owner.md", original);

    const direct = await call("PUT", "/note", { path: "notes/owner.md", content: "# Overwritten\n" }, "hermes");
    expect(direct.status).toBe(403);
    expect(direct.data.error).toBe("owner_note");
    expect((await vault.read("notes/owner.md"))?.content).toBe(original);

    const proposal = await call("POST", "/proposals", {
      path: "notes/owner.md",
      content: "# Owner note\n\nAgent suggestion.\n",
    }, "hermes");
    expect(proposal.status).toBe(201);
    expect(proposal.data.proposal).toMatchObject({ status: "pending", agent: "hermes", note: "notes/owner.md" });
    expect(proposal.data.proposal.diff).toContain("+Agent suggestion.");
    expect(proposal.data.proposal.diff).toContain("-Keep this text.");
    expect((await vault.read("notes/owner.md"))?.content).toBe(original);
  });

  test("B-033 timed grant expires, is listed expired, and malformed grant storage fails closed", async () => {
    const path = await root("grant");
    const { vault, call } = await apiFor(path);
    await vault.write("notes/owner.md", "# Owner\n\nOriginal.\n");

    const issued = await call("POST", "/grants", { agent: "hermes", note: "notes/owner.md", minutes: 2 });
    expect(issued.status).toBe(201);
    expect((await call("PUT", "/note", { path: "notes/owner.md", content: "# Owner\n\nGranted edit.\n" }, "hermes")).status).toBe(200);

    now = new Date(now.getTime() + 2 * 60_000 + 1);
    const denied = await call("PUT", "/note", { path: "notes/owner.md", content: "# Owner\n\nLate edit.\n" }, "hermes");
    expect(denied.status).toBe(403);
    expect((await call("GET", "/grants")).data.grants[0]).toMatchObject({ expired: true, agent: "hermes", note: "notes/owner.md" });
    expect((await vault.read("notes/owner.md"))?.content).toContain("Granted edit.");

    await writeFile(join(path, ".brain", "grants.json"), "{not-json");
    expect((await call("PUT", "/note", { path: "notes/owner.md", content: "# Forged\n" }, "hermes")).status).toBe(403);
  });

  test("B-039 offline queued writes flush once and B-040 sync keeps both offline conflict versions on both roots", async () => {
    const [a, b] = await Promise.all([root("device-a"), root("device-b")]);
    const vaultA = new BrainVault({ root: a, clock });
    const vaultB = new BrainVault({ root: b, clock });
    await Promise.all([vaultA.init(), vaultB.init()]);
    const queue = new WriteQueue(vaultA, clock);
    const queued = await queue.queue("notes/while-offline.md", "# Offline\n\nQueued on A.\n");
    expect((await queue.status()).pending).toBe(1);
    expect(await queue.flush()).toEqual({ applied: 1, duplicates: 0 });
    expect((await queue.status()).pending).toBe(0);
    await queue.queue(queued.path, queued.content);
    expect(await queue.flush()).toEqual({ applied: 0, duplicates: 1 });

    const left = "# Shared\n\nEdited offline on A.\n";
    const right = "# Shared\n\nEdited offline on B.\n";
    await vaultA.write("notes/shared.md", left);
    await vaultB.write("notes/shared.md", right);
    await vaultA.write("notes/only-a.md", "# A-only note\n");
    const report = await syncAdditive({ root: a, device: "device-a" }, { root: b, device: "device-b" });

    expect(report.ok).toBe(true);
    expect(report.conflicts).toHaveLength(1);
    expect((await vaultA.read("notes/shared.md"))?.content).toBe(left);
    expect((await vaultB.read("notes/shared.md"))?.content).toBe(right);
    expect(await vaultB.read("notes/only-a.md")).not.toBeNull();

    const filesA = await readdir(join(a, "notes"));
    const filesB = await readdir(join(b, "notes"));
    const conflictA = await Promise.all(filesA.filter(name => name.includes("conflict")).map(name => readFile(join(a, "notes", name), "utf8")));
    const conflictB = await Promise.all(filesB.filter(name => name.includes("conflict")).map(name => readFile(join(b, "notes", name), "utf8")));
    expect(conflictA).toContain(left);
    expect(conflictA).toContain(right);
    expect(conflictB).toContain(left);
    expect(conflictB).toContain(right);

    const afterFirstPass = [filesA.length, filesB.length];
    const repeat = await syncAdditive({ root: a, device: "device-a" }, { root: b, device: "device-b" });
    expect(repeat.conflicts).toHaveLength(0);
    expect(await readdir(join(a, "notes"))).toHaveLength(afterFirstPass[0]);
    expect(await readdir(join(b, "notes"))).toHaveLength(afterFirstPass[1]);
    expect((await vaultA.read("notes/while-offline.md"))?.content).toContain("Queued on A.");
  });
});
