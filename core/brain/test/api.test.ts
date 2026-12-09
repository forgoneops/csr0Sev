import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainCurator, BrainGuard, BrainSync, BrainVault, createBrainApi } from "../src/index.ts";

const dirs: string[] = [];
const setup = async () => {
  const root = await mkdtemp(join(tmpdir(), "brain-api-"));
  dirs.push(root);
  const vault = new BrainVault({ root });
  await vault.init();
  const guard = new BrainGuard(vault);
  await guard.setAccess([
    { name: "hermes", read: ["notes/**", "Inbox/**"], write: [] },
    { name: "codex", read: ["**"], write: ["agents/codex/**"] },
  ]);
  const api = createBrainApi({ vault, guard, sync: new BrainSync(vault), curator: new BrainCurator(vault, guard) });
  const call = async (method: string, path: string, body?: unknown, agent?: string) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (agent) headers["x-caesar-agent"] = agent;
    const response = await api(new Request(`http://127.0.0.1/api/brain${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: response!.status, data: await response!.json() as any };
  };
  await vault.write("notes/owner.md", "# Owner\n\nowner text\n");
  return { vault, guard, call };
};
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe("Brain API", () => {
  test("owner writes and reads a note; agents are held to the guard", async () => {
    const { call } = await setup();
    expect((await call("GET", "/note?path=notes/owner.md")).status).toBe(200);
    const denied = await call("PUT", "/note", { path: "notes/owner.md", content: "# Owner\n\nagent\n" }, "hermes");
    expect(denied.status).toBe(403);
    expect(denied.data.error).toBe("owner_note");
    const own = await call("PUT", "/note", { path: "agents/codex/mine.md", content: "# Mine\n" }, "codex");
    expect(own.status).toBe(200);
    expect((await call("GET", "/note?path=agents/codex/mine.md", undefined, "hermes")).status).toBe(403);
  });

  test("propose, conflict-safe accept, and owner-only grants", async () => {
    const { call, vault } = await setup();
    const proposal = await call("POST", "/proposals", { path: "notes/owner.md", content: "# Owner\n\nagent text\n" }, "hermes");
    expect(proposal.status).toBe(201);
    const id = proposal.data.proposal.id as string;
    expect((await call("POST", `/proposals/${id}/accept`, {}, "hermes")).status).toBe(403);

    const second = await call("POST", "/proposals", { path: "notes/owner.md", content: "# Owner\n\nsecond\n" }, "hermes");
    await vault.write("notes/owner.md", "# Owner\n\nowner edited\n");
    const conflict = await call("POST", `/proposals/${second.data.proposal.id}/accept`, {});
    expect(conflict.status).toBe(409);
    expect(conflict.data.proposal.status).toBe("conflict");

    const accepted = await call("POST", `/proposals/${id}/accept`, {});
    expect(accepted.status).toBe(409); // the note moved on, so the first proposal is stale too

    const grant = await call("POST", "/grants", { agent: "hermes", note: "notes/owner.md", minutes: 30 });
    expect(grant.status).toBe(201);
    const granted = await call("PUT", "/note", { path: "notes/owner.md", content: "# Owner\n\ngranted edit\n" }, "hermes");
    expect(granted.status).toBe(200);
    expect((await vault.read("notes/owner.md"))!.content).toContain("granted edit");
    expect((await call("DELETE", `/grants/${grant.data.grant.id}`)).status).toBe(200);
    expect((await call("PUT", "/note", { path: "notes/owner.md", content: "# Owner\n\nagain\n" }, "hermes")).status).toBe(403);
  });

  test("read routes answer and unknown routes are 404", async () => {
    const { call } = await setup();
    expect((await call("GET", "/notes")).data.notes).toHaveLength(1);
    expect((await call("GET", "/graph")).data.nodes).toHaveLength(1);
    expect((await call("GET", "/proposals")).data.proposals).toEqual([]);
    expect((await call("GET", "/sync/status")).data.role).toBe("source");
    expect((await call("GET", "/nope")).status).toBe(404);
  });
});
